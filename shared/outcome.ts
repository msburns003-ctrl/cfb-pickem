import type { AtsResult, Game } from "./schema";

type GameLine = Pick<Game, "awayTeam" | "homeTeam" | "favoriteTeam" | "spread" | "pickType">;

/**
 * Winner and ATS result for a given score. Grading uses this on final scores;
 * the live view uses it on in-progress scores, so both always follow the same
 * league rules.
 */
export function outcomeFromScores(game: GameLine, awayScore: number, homeScore: number) {
  const winner = awayScore > homeScore ? game.awayTeam : homeScore > awayScore ? game.homeTeam : null; // null = tie (rare in CFB, treat as push-ish)

  const favoriteIsAway = game.favoriteTeam === game.awayTeam;
  const favoriteScore = favoriteIsAway ? awayScore : homeScore;
  const underdogScore = favoriteIsAway ? homeScore : awayScore;
  const favoriteMargin = favoriteScore - underdogScore;

  let atsResult: AtsResult;
  if (favoriteMargin === game.spread) {
    atsResult = "push";
  } else if (favoriteMargin > game.spread) {
    atsResult = "favorite";
  } else {
    atsResult = "underdog";
  }

  return { winner, atsResult };
}

/** The team that covered, or null on a push. */
export function coveringTeam(game: GameLine, atsResult: AtsResult): string | null {
  if (atsResult === "push") return null;
  if (atsResult === "favorite") return game.favoriteTeam;
  return game.awayTeam === game.favoriteTeam ? game.homeTeam : game.awayTeam;
}

export type LivePickStatus = "winning" | "losing" | "even";

/** How a pick stands at the current score, using the game's SU/ATS rule. */
export function livePickStatus(game: GameLine, selectedTeam: string, awayScore: number, homeScore: number): LivePickStatus {
  const { winner, atsResult } = outcomeFromScores(game, awayScore, homeScore);
  if (atsResult === "push") return "even";
  const leader = game.pickType === "SU" ? winner : coveringTeam(game, atsResult);
  if (leader === null) return "even";
  return leader === selectedTeam ? "winning" : "losing";
}

export type PickResult = "won" | "lost" | "push" | "pending";

/**
 * How a member's pick on a game has turned out, for coloring it: graded picks
 * use the official result; a final score not yet graded uses the unofficial
 * result from that score; anything else (not started, in progress) is pending.
 */
export function pickResult(
  game: GameLine & Pick<Game, "status" | "atsResult">,
  pick: { isCorrect: boolean | null; pointsEarned: number | null } | null | undefined,
  selectedTeam: string | null | undefined,
  finalScore?: { awayScore: number; homeScore: number } | null,
): PickResult {
  if (!selectedTeam) return "pending";
  if (game.status === "final" && pick && pick.pointsEarned != null && pick.isCorrect != null) {
    if (pick.isCorrect) return "won";
    return game.atsResult === "push" ? "push" : "lost";
  }
  if (finalScore) {
    const status = livePickStatus(game, selectedTeam, finalScore.awayScore, finalScore.homeScore);
    return status === "winning" ? "won" : status === "losing" ? "lost" : "push";
  }
  return "pending";
}

/** Tiered points for a winning underdog bonus pick, based on the spread magnitude. */
export function upsetPickPoints(spread: number): number {
  const s = Math.abs(spread);
  if (s >= 15) return 3;
  if (s >= 7.5) return 2;
  if (s >= 0.5) return 1;
  return 0;
}

/**
 * Base points a correct pick on this game is worth: the game's own point
 * value when an admin set one, else (legacy) 2 for a money game and 1 otherwise.
 */
export function gamePointValue(game: { isMoneyGame: boolean; pointValue?: number | null }): number {
  if (game.pointValue != null) return game.pointValue;
  return game.isMoneyGame ? 2 : 1;
}

/**
 * Points for one decided pick. Normal picks earn the base when correct. A
 * Lock of the Week (only in weeks with the feature on) earns double when
 * correct and loses the base when wrong. A push earns nobody anything.
 */
export function pickPoints(base: number, outcome: "win" | "loss" | "push", isLock: boolean): number {
  if (outcome === "push") return 0;
  if (isLock) return outcome === "win" ? 2 * base : -base;
  return outcome === "win" ? base : 0;
}

/** Smallest and largest wager on a wager game. */
export const WAGER_MIN = 1;
export const WAGER_MAX = 5;

/** True for a whole number from WAGER_MIN to WAGER_MAX. */
export function isValidWager(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n >= WAGER_MIN && n <= WAGER_MAX;
}

/** The points a pick risks on a wager game; a pick with no wager saved counts as the minimum. */
export function wagerOf(pick: { wager?: number | null } | null | undefined): number {
  return isValidWager(pick?.wager) ? pick!.wager! : WAGER_MIN;
}

/**
 * Points for one decided pick on a wager game: +wager when right, -wager when
 * wrong, 0 on a push. (There is no lock or point value on a wager game.)
 */
export function wagerPoints(wager: number, outcome: "win" | "loss" | "push"): number {
  if (outcome === "push") return 0;
  return outcome === "win" ? wager : -wager;
}

/**
 * Points for one decided pick on any game: wager games risk the pick's wager,
 * everything else uses the game's base points and (in lock weeks) the lock.
 */
export function scorePick(
  game: { isMoneyGame: boolean; pointValue?: number | null; isWagerGame?: boolean },
  pick: { isLock?: boolean; wager?: number | null },
  outcome: "win" | "loss" | "push",
  lockEnabled: boolean,
): number {
  if (game.isWagerGame === true) return wagerPoints(wagerOf(pick), outcome);
  return pickPoints(gamePointValue(game), outcome, lockEnabled && pick.isLock === true);
}

/**
 * The latest any prop in a week can lock, as epoch ms: the admin's
 * `propLockTime` override if set, but never later than the week's pick
 * deadline (a prop can't be picked after the week itself locks).
 */
export function propCapMs(week: { propLockTime?: string | null; pickDeadline: string }): number {
  const deadline = new Date(week.pickDeadline).getTime();
  const override = week.propLockTime ? new Date(week.propLockTime).getTime() : NaN;
  return Number.isNaN(override) ? deadline : Math.min(override, deadline);
}

/**
 * When picks on one player prop close, as epoch ms. Each prop locks on its
 * own: at its game's kickoff (`prop.gameId`, any game in the week), capped
 * by the week's prop cap (see propCapMs). A prop with no game, or a game
 * that isn't found, locks at the cap.
 */
export function propLockMs(
  prop: { gameId: number | null },
  week: { propLockTime?: string | null; pickDeadline: string },
  games: { id: number; kickoff: string }[],
): number {
  const cap = propCapMs(week);
  if (prop.gameId == null) return cap;
  const game = games.find((g) => g.id === prop.gameId);
  const kickoff = game ? new Date(game.kickoff).getTime() : NaN;
  return Number.isNaN(kickoff) ? cap : Math.min(kickoff, cap);
}

/** A prop is closed once its own lock time passes, or the week is no longer open. */
export function propClosed(
  prop: { gameId: number | null },
  week: { status: string; propLockTime?: string | null; pickDeadline: string },
  games: { id: number; kickoff: string }[],
  now: number,
): boolean {
  return week.status !== "open" || now >= propLockMs(prop, week, games);
}

/** Result of a prop from the stat that actually happened. */
export function propResultFor(actualValue: number, line: number): "over" | "under" | "push" {
  return actualValue > line ? "over" : actualValue < line ? "under" : "push";
}

/** "+3", "-3" or "0". */
export function signedPoints(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

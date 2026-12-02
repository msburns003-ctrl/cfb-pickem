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
 * value when it has one, else 2 for a money game and 1 otherwise.
 */
export function gamePointValue(game: { isMoneyGame: boolean; pointValue?: number | null }): number {
  if (game.pointValue != null && game.pointValue > 0) return game.pointValue;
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

/**
 * When picks on a week's player props close, as epoch ms. Every prop in the
 * week locks together: the admin's `propLockTime` if set, else the earliest
 * kickoff among the selected games, else the week's pick deadline. The week's
 * pick deadline is also a hard cap (a prop can't be picked after the week
 * itself locks, even if an admin sets a later prop lock time).
 */
export function propLockMs(
  week: { propLockTime?: string | null; pickDeadline: string },
  games: { isSelected: boolean; kickoff: string }[],
): number {
  const deadline = new Date(week.pickDeadline).getTime();
  let effective = week.propLockTime ? new Date(week.propLockTime).getTime() : NaN;
  if (Number.isNaN(effective)) {
    const kickoffs = games.filter((g) => g.isSelected).map((g) => new Date(g.kickoff).getTime()).filter((t) => !Number.isNaN(t));
    effective = kickoffs.length > 0 ? Math.min(...kickoffs) : deadline;
  }
  return Math.min(effective, deadline);
}

/** Props are closed once the lock time passes, or the week is no longer open. */
export function propsClosed(week: { status: string; propLockTime?: string | null; pickDeadline: string }, games: { isSelected: boolean; kickoff: string }[], now: number): boolean {
  return week.status !== "open" || now >= propLockMs(week, games);
}

/** Result of a prop from the stat that actually happened. */
export function propResultFor(actualValue: number, line: number): "over" | "under" | "push" {
  return actualValue > line ? "over" : actualValue < line ? "under" : "push";
}

/** "+3", "-3" or "0". */
export function signedPoints(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

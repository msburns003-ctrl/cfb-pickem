import { storage } from "./storage";
import { invalidate, prefixes } from "./cache";
import type {
  Game,
  Week,
  Pick,
  UpsetPick,
  PropPick,
  Prop,
  CristoBallEntry,
  CristoBallResults,
  CristoBallPointsBreakdown,
  PickRecord,
  MemberSeasonStats,
  SeasonStatsResponse,
} from "@shared/schema";
import {
  CRISTO_BALL_CATEGORIES,
  CRISTO_BALL_SEASON_QUESTIONS,
  CRISTO_BALL_CHOICE_QUESTIONS,
  CRISTO_BALL_WIN_TOTALS,
  CRISTO_BALL_NATIONAL_CHAMP_POINTS,
  CRISTO_BALL_HEISMAN_POINTS,
  CRISTO_BALL_PLAYOFF_TEAM_POINTS,
  CRISTO_BALL_PLAYOFF_TEAM_COUNT,
} from "@shared/schema";
import { outcomeFromScores, coveringTeam, upsetPickPoints, scorePick, propResultFor } from "@shared/outcome";

export const ATS_THRESHOLD = 5.5; // spread magnitude above which a pick is ATS instead of straight-up

export function computePickType(spread: number): "SU" | "ATS" {
  return Math.abs(spread) > ATS_THRESHOLD ? "ATS" : "SU";
}

/**
 * Pick type after a game's spread changes (admin edit or ESPN line refresh).
 * Normally recomputed from the spread, EXCEPT a game that has an explicit point
 * value and is already ATS keeps ATS: those games are set up by hand (e.g. a
 * week where every game is against the spread), and a small spread must not
 * silently flip them back to straight up.
 */
export function pickTypeAfterSpreadChange(
  game: { pickType: "SU" | "ATS"; pointValue?: number | null; isWagerGame?: boolean },
  newSpread: number,
): "SU" | "ATS" {
  // A wager game is always against the spread, however small the line gets.
  if (game.isWagerGame === true) return "ATS";
  if (game.pointValue != null && game.pickType === "ATS") return "ATS";
  return computePickType(newSpread);
}

/**
 * Determines the winner and ATS result of a finished game.
 */
export function gradeGameOutcome(game: Game) {
  if (game.awayScore == null || game.homeScore == null) {
    throw new Error("Game is missing final score");
  }
  return outcomeFromScores(game, game.awayScore, game.homeScore);
}

/**
 * Determines the N selected games whose picks are most evenly split (smallest
 * absolute difference between the two side pick-counts) and flags them as
 * money games worth 2x points. Reads whatever picks have been submitted at
 * the time it's called, so it must only run once picks are locked in.
 * Games with an explicit point value are never candidates (and are cleared if
 * they were flagged): their points come only from that value.
 */
export async function assignMoneyGames(weekId: number): Promise<void> {
  const week = await storage.getWeek(weekId);
  if (!week) throw new Error("Week not found");

  const allGames = await storage.listGamesByWeek(weekId);
  const selectedGames = allGames.filter((g) => g.isSelected);
  const weekPicks = await storage.listPicksByWeek(weekId);

  const splitDiff = new Map<number, number>();
  for (const game of selectedGames) {
    const gamePicks = weekPicks.filter((p) => p.gameId === game.id);
    const teamACount = gamePicks.filter((p) => p.selectedTeam === game.awayTeam).length;
    const teamBCount = gamePicks.filter((p) => p.selectedTeam === game.homeTeam).length;
    splitDiff.set(game.id, Math.abs(teamACount - teamBCount));
  }
  const moneyGameIds = new Set(
    selectedGames
      .filter((g) => g.pointValue == null && g.isWagerGame !== true)
      // Ties go to the earlier-imported game (sortOrder), as before games were
      // listed by kickoff, so list order never changes which game is chosen.
      .sort((a, b) => (splitDiff.get(a.id) ?? 0) - (splitDiff.get(b.id) ?? 0) || a.sortOrder - b.sortOrder)
      // Lock-of-the-Week weeks have no money games: points come only from
      // each game's value and the lock.
      .slice(0, week.lockOfWeekEnabled === true ? 0 : Math.max(0, week.moneyGameCount))
      .map((g) => g.id),
  );
  for (const game of selectedGames) {
    await storage.updateGame(game.id, { isMoneyGame: moneyGameIds.has(game.id) });
  }
}

/**
 * Fires the money-game assignment exactly once, the first time a week is
 * observed to be locked (deadline passed, or an admin manually locked it).
 * Safe to call on every read of the week — it's a no-op once
 * `moneyGamesAssigned` is true, and it does nothing before lock so picks
 * submitted while the week is still open can't be influenced by knowing
 * which games are worth double points.
 */
export async function ensureMoneyGamesAssigned(week: Week): Promise<Week> {
  if (week.moneyGamesAssigned) return week;

  const now = Date.now();
  const isLocked =
    week.status === "locked" ||
    week.status === "graded" ||
    (week.status === "open" && now >= new Date(week.pickDeadline).getTime());
  if (!isLocked) return week;

  await assignMoneyGames(week.id);
  const updated = await storage.updateWeek(week.id, { moneyGamesAssigned: true });
  // This mutation happens lazily inside read routes (dashboard/grid), so it
  // isn't covered by the admin-write cache invalidation middleware. Without
  // this, other users could briefly see a cached grid/dashboard from just
  // before lock with no money games labeled. It only fires once per week
  // (no-op above on every call after), so blanket invalidation here is cheap.
  invalidate(prefixes.grid);
  invalidate(prefixes.dashboard);
  return updated ?? week;
}

export interface GradeCompletedGamesResult {
  gradedGameIds: number[];
  pendingGameIds: number[];
  weekFullyGraded: boolean;
}

/**
 * Grades every selected game that's currently marked final — assigning
 * points to correct picks (including the 2x money-game bonus and, in weeks
 * with Lock of the Week on, double points or minus the base for the lock; and grading
 * the bonus upset pick for any now-final game it references) — while
 * leaving games still in progress untouched. Can be called repeatedly as
 * more games finish throughout the week; the week's status only flips to
 * "graded" once every selected game has been scored.
 */
export async function gradeCompletedGames(weekId: number): Promise<GradeCompletedGamesResult> {
  let week = await storage.getWeek(weekId);
  if (!week) throw new Error("Week not found");

  // Safety net: make sure money games are committed even if no read path
  // has observed the lock transition yet (e.g. admin locks and immediately grades).
  week = await ensureMoneyGamesAssigned(week);

  const allGames = await storage.listGamesByWeek(weekId);
  const selectedGames = allGames.filter((g) => g.isSelected);
  const finalGames = selectedGames.filter((g) => g.status === "final");
  const pendingGames = selectedGames.filter((g) => g.status !== "final");

  if (finalGames.length === 0) {
    throw new Error("No selected games are marked final yet.");
  }

  const weekPicks = await storage.listPicksByWeek(weekId);
  const lockWeek = week.lockOfWeekEnabled === true;

  // Compute every write in memory first, then send them as a small number of
  // batched database calls (one upsert per table, chunked at 200 rows) instead
  // of one request per game/pick. A whole week's grading — potentially
  // hundreds of picks — used to mean hundreds of sequential round-trips,
  // where a single transient failure partway through left the week
  // half-graded with no easy way to tell where it stopped. Batching collapses
  // that to a handful of calls, so there's far less exposure to any one
  // hiccup, and a failure is all-or-nothing per table rather than silently
  // partial.
  const gameUpdates: Array<{ id: number } & Partial<Game>> = [];
  const pickUpdates: Array<{ id: number } & Partial<Pick>> = [];

  for (const game of finalGames) {
    const result = gradeGameOutcome(game);
    // Use an explicit `null` (never `undefined`) here: the batch upsert sends
    // a fully-merged row per id, and every row in one upsert call must carry
    // the same explicit keys for `winner` to be applied consistently.
    gameUpdates.push({ id: game.id, winner: result.winner ?? null, atsResult: result.atsResult });

    const gamePicks = weekPicks.filter((p) => p.gameId === game.id);
    for (const pick of gamePicks) {
      let isCorrect: boolean;
      if (result.atsResult === "push") {
        isCorrect = false; // pushes earn nobody points
      } else if (game.pickType === "SU") {
        isCorrect = pick.selectedTeam === result.winner;
      } else {
        // ATS: correct if you picked the side that covered
        isCorrect = pick.selectedTeam === coveringTeam(game, result.atsResult);
      }
      const outcome = result.atsResult === "push" ? "push" : isCorrect ? "win" : "loss";
      // is_lock is ignored in weeks without the feature, so earlier weeks
      // grade exactly as before. A lost lock scores below zero. A wager game
      // scores +wager or -wager instead (see scorePick).
      const pointsEarned = scorePick(game, pick, outcome, lockWeek);
      pickUpdates.push({ id: pick.id, isCorrect, pointsEarned });
    }
  }

  await storage.batchUpdateGames(gameUpdates);
  await storage.batchUpdatePicks(pickUpdates);

  // Grade any bonus upset pick whose underlying game is now final.
  const weekUpsetPicks = await storage.listUpsetPicksByWeek(weekId);
  const upsetUpdates: Array<{ id: number } & Partial<UpsetPick>> = [];
  for (const up of weekUpsetPicks) {
    const game = allGames.find((g) => g.id === up.gameId);
    if (!game || game.status !== "final" || game.awayScore == null || game.homeScore == null) continue;
    const result = gradeGameOutcome(game);
    let outcome: "win" | "loss" | "push";
    let pointsEarned = 0;
    if (result.winner === null) {
      outcome = "push";
    } else if (result.winner === up.underdogTeam) {
      outcome = "win";
      pointsEarned = upsetPickPoints(up.spread);
    } else {
      outcome = "loss";
    }
    upsetUpdates.push({ id: up.id, result: outcome, pointsEarned });
  }
  await storage.batchUpdateUpsetPicks(upsetUpdates);

  const weekFullyGraded = pendingGames.length === 0;
  if (weekFullyGraded && week.status !== "graded") {
    await storage.updateWeek(weekId, { status: "graded" });
  }

  return {
    gradedGameIds: finalGames.map((g) => g.id),
    pendingGameIds: pendingGames.map((g) => g.id),
    weekFullyGraded,
  };
}

/**
 * Sets (or, with null, clears) the actual stat for a prop and grades every
 * pick on it: correct = the prop's points, wrong = 0, push = 0. Safe to run
 * again after a correction or after the line/points change: every pick is
 * recomputed from the prop as it stands. Props are graded only here (admin
 * entry); the week grading routine and auto-grade never touch them, and a
 * Lock of the Week never applies to a prop.
 */
export async function gradeProp(propId: number, actualValue: number | null): Promise<Prop> {
  const prop = await storage.getProp(propId);
  if (!prop) throw new Error("Prop not found");
  const updated = await storage.updateProp(propId, {
    actualValue,
    result: actualValue == null ? "pending" : propResultFor(actualValue, prop.line),
  });
  await regradePropPicks(updated ?? prop);
  return updated ?? prop;
}

/** Recomputes every pick on a prop from its stored result, line and points. */
export async function regradePropPicks(prop: Prop): Promise<void> {
  const picks = await storage.listPropPicksByProp(prop.id);
  await storage.batchUpdatePropPicks(
    picks.map((pk) =>
      prop.result === "pending"
        ? { id: pk.id, isCorrect: null, pointsEarned: null }
        : prop.result === "push"
          ? { id: pk.id, isCorrect: false, pointsEarned: 0 }
          : { id: pk.id, isCorrect: pk.selection === prop.result, pointsEarned: pk.selection === prop.result ? prop.points : 0 },
    ),
  );
}

// Lives in shared/outcome.ts so the live projection uses the same tiers.
export { upsetPickPoints };

export interface StandingsRow {
  userId: number;
  name: string;
  weeklyPoints: Record<number, number>; // weekId -> points
  cristoBallPoints: number | null; // null = not graded yet (official, counts in total)
  cristoBallLivePoints: number | null; // earned vs actuals entered so far; null = no actuals yet. Counts in totalPoints until the final grade.
  totalPoints: number;
  rank: number;
  previousRank: number | null; // rank as of the prior graded week; null if not enough graded weeks yet
}

/**
 * How many Cristo-Ball questions have a decided actual result entered so far,
 * out of the full set (conference champs, season questions, choice question,
 * win totals, national champ, playoff slots, Heisman). The standings UI uses
 * this to show live Cristo-Ball points only once actuals start coming in.
 */
export function cristoBallProgress(results: CristoBallResults | null | undefined): { decided: number; total: number } {
  let decided = 0;
  for (const cat of CRISTO_BALL_CATEGORIES) if (results?.actualPicks?.[cat.key]) decided += 1;
  for (const q of CRISTO_BALL_SEASON_QUESTIONS) {
    const actual = results?.actualSeasonAnswers?.[q.key];
    if (actual === true || actual === false) decided += 1;
  }
  for (const q of CRISTO_BALL_CHOICE_QUESTIONS) if (results?.actualChoicePicks?.[q.key]) decided += 1;
  for (const w of CRISTO_BALL_WIN_TOTALS) {
    const actualWins = results?.actualWinTotals?.[w.key];
    if (actualWins !== null && actualWins !== undefined) decided += 1;
  }
  if (results?.actualNationalChamp) decided += 1;
  decided += (results?.actualPlayoffTeams ?? []).filter((t) => t && t.trim()).length;
  if (results?.actualHeisman) decided += 1;

  const total =
    CRISTO_BALL_CATEGORIES.length +
    CRISTO_BALL_SEASON_QUESTIONS.length +
    CRISTO_BALL_CHOICE_QUESTIONS.length +
    CRISTO_BALL_WIN_TOTALS.length +
    1 + // national champion
    CRISTO_BALL_PLAYOFF_TEAM_COUNT +
    1; // Heisman
  return { decided, total };
}

/**
 * Determines the season year standings/Cristo-Ball should key off of: the most
 * recent season represented among existing weeks, falling back to the current
 * calendar year if no weeks exist yet.
 */
export async function getCurrentSeasonYear(): Promise<number> {
  const allWeeks = await storage.listWeeks();
  if (allWeeks.length === 0) return new Date().getFullYear();
  return Math.max(...allWeeks.map((w) => w.seasonYear));
}

/**
 * The Cristo-Ball entry lock deadline. An admin-configured deadline (stored
 * on cristo_ball_results.lock_deadline) always takes priority, so Cristo-Ball
 * can be opened or closed independently of any week's picks. If no explicit
 * deadline has ever been set, this falls back to the legacy behavior: the
 * earliest weekly pick deadline in the season (i.e. Week 1's deadline).
 * Returns null if there's no explicit deadline and no weeks exist either.
 */
export async function getCristoBallLockDeadline(seasonYear: number): Promise<string | null> {
  const results = await storage.getCristoBallResults(seasonYear);
  if (results?.lockDeadline) return results.lockDeadline;

  const allWeeks = await storage.listWeeks();
  const seasonWeeks = allWeeks.filter((w) => w.seasonYear === seasonYear);
  if (seasonWeeks.length === 0) return null;
  return seasonWeeks.reduce((earliest, w) => (w.pickDeadline < earliest ? w.pickDeadline : earliest), seasonWeeks[0].pickDeadline);
}

function normalizeAnswer(s: string | null | undefined): string {
  return (s ?? "").trim().toLowerCase();
}

/**
 * Grades a single Cristo-Ball entry against the season's actual results.
 * Conference champs and season yes/no questions require an exact match;
 * national champ and playoff-field picks use case-insensitive/trimmed text
 * matching so minor formatting differences ("Ohio St" vs "Ohio State") don't
 * need admin intervention as long as the wording matches.
 */
export function gradeCristoBallEntry(
  entry: CristoBallEntry,
  results: CristoBallResults,
): { total: number; breakdown: CristoBallPointsBreakdown } {
  const conferencePoints: Record<string, number> = {};
  for (const cat of CRISTO_BALL_CATEGORIES) {
    const actual = results.actualPicks[cat.key];
    const pick = entry.picks[cat.key];
    conferencePoints[cat.key] = actual && pick && normalizeAnswer(actual) === normalizeAnswer(pick) ? cat.points : 0;
  }

  const seasonAnswerPoints: Record<string, number> = {};
  for (const q of CRISTO_BALL_SEASON_QUESTIONS) {
    const actual = results.actualSeasonAnswers[q.key];
    const answer = entry.seasonAnswers[q.key];
    seasonAnswerPoints[q.key] = actual !== null && actual !== undefined && answer === actual ? q.points : 0;
  }

  const choicePoints: Record<string, number> = {};
  for (const q of CRISTO_BALL_CHOICE_QUESTIONS) {
    const actual = results.actualChoicePicks?.[q.key];
    const pick = entry.choicePicks?.[q.key];
    choicePoints[q.key] = actual && pick && normalizeAnswer(actual) === normalizeAnswer(pick) ? q.points : 0;
  }

  const winTotalPoints: Record<string, number> = {};
  for (const w of CRISTO_BALL_WIN_TOTALS) {
    const actualWins = results.actualWinTotals?.[w.key];
    const pick = entry.winTotalPicks?.[w.key];
    if (actualWins === null || actualWins === undefined || !pick) {
      winTotalPoints[w.key] = 0;
      continue;
    }
    const actualSide: "over" | "under" = actualWins > w.line ? "over" : "under";
    winTotalPoints[w.key] = pick === actualSide ? w.points : 0;
  }

  const nationalChampPoints =
    results.actualNationalChamp &&
    entry.nationalChampPick &&
    normalizeAnswer(results.actualNationalChamp) === normalizeAnswer(entry.nationalChampPick)
      ? CRISTO_BALL_NATIONAL_CHAMP_POINTS
      : 0;

  const actualPlayoffSet = new Set((results.actualPlayoffTeams ?? []).map(normalizeAnswer).filter(Boolean));
  const playoffMatches = (entry.playoffPicks ?? []).filter((p) => actualPlayoffSet.has(normalizeAnswer(p))).length;
  const playoffPoints = playoffMatches * CRISTO_BALL_PLAYOFF_TEAM_POINTS;

  const heismanPoints =
    results.actualHeisman &&
    entry.heismanPick &&
    normalizeAnswer(results.actualHeisman) === normalizeAnswer(entry.heismanPick)
      ? CRISTO_BALL_HEISMAN_POINTS
      : 0;

  const breakdown: CristoBallPointsBreakdown = {
    conferencePoints,
    seasonAnswerPoints,
    choicePoints,
    winTotalPoints,
    nationalChampPoints,
    playoffPoints,
    heismanPoints,
  };

  const total =
    Object.values(conferencePoints).reduce((a, b) => a + b, 0) +
    Object.values(seasonAnswerPoints).reduce((a, b) => a + b, 0) +
    Object.values(choicePoints).reduce((a, b) => a + b, 0) +
    Object.values(winTotalPoints).reduce((a, b) => a + b, 0) +
    nationalChampPoints +
    playoffPoints +
    heismanPoints;

  return { total, breakdown };
}

// Run `fn` over `items` with at most `limit` calls in flight, keeping order.
// Every storage call goes through the pplx.app credential relay (~150-300ms a
// round trip), so walking the season's weeks one query at a time took 20s+
// per standings computation and the pages timed out. Bounded parallelism
// keeps that to a couple of seconds without flooding the relay.
export async function mapWithConcurrency<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

export interface WeekPickData {
  picks: Pick[];
  upsets: UpsetPick[];
  propPicks: PropPick[];
}

/**
 * True when this week has at least one graded game pick, upset pick, or prop
 * pick. `pointsEarned` can be 0 or negative, so it is tested with `!= null`.
 * Ungraded upset picks store `pointsEarned` 0, so they are detected by result.
 */
export function weekHasGradedPicks(data: WeekPickData | undefined): boolean {
  if (!data) return false;
  if (data.picks.some((p) => p.pointsEarned != null)) return true;
  if (data.propPicks.some((p) => p.pointsEarned != null)) return true;
  if (data.upsets.some((u) => u.result !== "pending")) return true;
  return false;
}

/**
 * The week Season standings should show as in progress: locked, open past
 * the pick deadline, or still open before the deadline once any pick in it
 * has been graded (early games can finish while later games are still open).
 * Graded and setup weeks are never current. If more than one week qualifies,
 * the latest week number wins.
 */
export function selectCurrentStandingsWeek(
  weeks: readonly Week[],
  weekData: Map<number, WeekPickData>,
  now = Date.now(),
): Week | null {
  return (
    weeks
      .filter((w) => {
        if (w.status === "locked") return true;
        if (w.status !== "open") return false;
        if (now >= new Date(w.pickDeadline).getTime()) return true;
        return weekHasGradedPicks(weekData.get(w.id));
      })
      .sort((a, b) => b.weekNumber - a.weekNumber)[0] ?? null
  );
}

/** Loads every week's picks, upset picks and prop picks, a few weeks at a time. */
export async function loadWeekPickData(weekIds: readonly number[]): Promise<Map<number, WeekPickData>> {
  const rows = await mapWithConcurrency(weekIds, 6, async (weekId) => {
    const [picks, upsets, propPicks] = await Promise.all([
      storage.listPicksByWeek(weekId),
      storage.listUpsetPicksByWeek(weekId),
      storage.listPropPicksByWeek(weekId),
    ]);
    return [weekId, { picks, upsets, propPicks }] as const;
  });
  return new Map(rows);
}

/**
 * Computes season standings. By default, across all graded weeks, plus
 * Cristo-Ball points: earned so far against the actuals entered until the
 * final grade, then the official graded points. Ties share the same
 * rank (no tiebreaker), matching the league's historical convention.
 *
 * When `weekIdsFilter` is provided, only picks/upset picks from those weeks
 * are accumulated (used to reconstruct "standings as of a prior week" for
 * rank-change comparisons); Cristo-Ball points are always included, since Cristo-Ball is a single season-long lump sum rather than a
 * per-week component.
 */
export async function computeStandings(weekIdsFilter?: number[], preloaded?: Map<number, WeekPickData>): Promise<StandingsRow[]> {
  const allUsers = (await storage.listUsers()).filter((u) => !u.isAdmin || true);
  const allWeeks = (await storage.listWeeks()).filter((w) => !weekIdsFilter || weekIdsFilter.includes(w.id));
  const seasonYear = await getCurrentSeasonYear();
  const cristoBallResults = await storage.getCristoBallResults(seasonYear);
  const cristoBallGraded = !!cristoBallResults?.gradedAt;
  // Live Cristo-Ball points: once any actual results have been entered, every
  // entry is graded against them on the fly and counted in totalPoints (and so
  // in ranks). Once the admin runs the final grade (gradedAt set), the stored
  // official points replace them.
  const hasCristoBallActuals = cristoBallResults ? cristoBallProgress(cristoBallResults).decided > 0 : false;
  const cristoBallEntries = cristoBallResults ? await storage.listCristoBallEntries(seasonYear) : [];
  const cristoBallByUser = new Map(cristoBallEntries.map((e) => [e.userId, e]));
  const cristoBallLiveByUser = new Map<number, number>();
  if (hasCristoBallActuals && cristoBallResults) {
    for (const entry of cristoBallEntries) {
      cristoBallLiveByUser.set(entry.userId, gradeCristoBallEntry(entry, cristoBallResults).total);
    }
  }

  const totals = new Map<
    number,
    { name: string; weeklyPoints: Record<number, number>; cristoBallPoints: number | null; cristoBallLivePoints: number | null; total: number }
  >();
  for (const u of allUsers) {
    const cristoBallPoints = cristoBallGraded ? cristoBallByUser.get(u.id)?.pointsEarned ?? 0 : null;
    const cristoBallLivePoints = cristoBallLiveByUser.get(u.id) ?? null;
    const total = cristoBallPoints ?? cristoBallLivePoints ?? 0;
    totals.set(u.id, { name: u.name, weeklyPoints: {}, cristoBallPoints, cristoBallLivePoints, total });
  }

  const missing = allWeeks.filter((w) => !preloaded?.has(w.id)).map((w) => w.id);
  const loaded = missing.length > 0 ? await loadWeekPickData(missing) : new Map<number, WeekPickData>();
  for (const week of allWeeks) {
    const data = preloaded?.get(week.id) ?? loaded.get(week.id)!;
    const weekPicks = data.picks;
    const weekUpsets = data.upsets;
    const weekPropPicks = data.propPicks;
    for (const pick of weekPicks) {
      if (pick.pointsEarned == null) continue;
      const entry = totals.get(pick.userId);
      if (!entry) continue;
      entry.weeklyPoints[week.id] = (entry.weeklyPoints[week.id] ?? 0) + pick.pointsEarned;
      entry.total += pick.pointsEarned;
    }
    for (const up of weekUpsets) {
      const entry = totals.get(up.userId);
      if (!entry) continue;
      entry.weeklyPoints[week.id] = (entry.weeklyPoints[week.id] ?? 0) + up.pointsEarned;
      entry.total += up.pointsEarned;
    }
    for (const pp of weekPropPicks) {
      if (pp.pointsEarned == null) continue;
      const entry = totals.get(pp.userId);
      if (!entry) continue;
      entry.weeklyPoints[week.id] = (entry.weeklyPoints[week.id] ?? 0) + pp.pointsEarned;
      entry.total += pp.pointsEarned;
    }
  }

  const rows: StandingsRow[] = Array.from(totals.entries()).map(([userId, v]) => ({
    userId,
    name: v.name,
    weeklyPoints: v.weeklyPoints,
    cristoBallPoints: v.cristoBallPoints,
    cristoBallLivePoints: v.cristoBallLivePoints,
    totalPoints: v.total,
    rank: 0,
    previousRank: null,
  }));

  rows.sort((a, b) => b.totalPoints - a.totalPoints);

  // Shared rank on ties (no tiebreaker)
  let currentRank = 0;
  let previousPoints: number | null = null;
  let position = 0;
  for (const row of rows) {
    position += 1;
    if (previousPoints === null || row.totalPoints !== previousPoints) {
      currentRank = position;
      previousPoints = row.totalPoints;
    }
    row.rank = currentRank;
  }

  return rows;
}

// ---------- Season stats ----------

function emptyRecord(): PickRecord {
  return { wins: 0, losses: 0, pushes: 0 };
}

function addResult(r: PickRecord, result: "win" | "loss" | "push") {
  if (result === "win") r.wins++;
  else if (result === "loss") r.losses++;
  else r.pushes++;
}

// Shared rank on ties, highest value first.
function rankBy<T>(items: T[], value: (item: T) => number): Map<T, number> {
  const sorted = [...items].sort((a, b) => value(b) - value(a));
  const ranks = new Map<T, number>();
  sorted.forEach((item, i) => {
    const prev = sorted[i - 1];
    ranks.set(item, prev !== undefined && value(prev) === value(item) ? ranks.get(prev)! : i + 1);
  });
  return ranks;
}

/**
 * Season stats for every member, built from graded picks only (the same data
 * standings use, so totals always match). A pick on a game that pushed ATS
 * counts as a push here even though it scores 0, like a loss.
 */
export async function computeSeasonStats(): Promise<SeasonStatsResponse> {
  const standings = await computeStandings();
  const users = await storage.listUsers();
  const allWeeks = (await storage.listWeeks()).sort((a, b) => a.weekNumber - b.weekNumber);

  const stats = new Map<number, MemberSeasonStats>();
  for (const row of standings) {
    stats.set(row.userId, {
      userId: row.userId,
      name: row.name,
      rank: row.rank,
      totalPoints: row.totalPoints,
      overall: emptyRecord(),
      ats: emptyRecord(),
      su: emptyRecord(),
      money: emptyRecord(),
      lock: emptyRecord(),
      upsets: { ...emptyRecord(), points: 0 },
      props: { ...emptyRecord(), points: 0 },
      weeks: [],
      weeklyWins: 0,
      weeklyPushes: 0,
      bestWeek: null,
      longestStreak: 0,
      currentStreak: 0,
    });
  }

  // Graded picks per member in kickoff order, for streaks.
  const timeline = new Map<number, { kickoff: string; gameId: number; correct: boolean; push: boolean }[]>();
  const cumulative = new Map<number, number>(users.map((u) => [u.id, 0]));
  const weeksOut: SeasonStatsResponse["weeks"] = [];

  const weekRows = await mapWithConcurrency(allWeeks, 6, async (week) => {
    const [picks, upsets, propList, propPicks, games] = await Promise.all([
      storage.listPicksByWeek(week.id),
      storage.listUpsetPicksByWeek(week.id),
      storage.listPropsByWeek(week.id),
      storage.listPropPicksByWeek(week.id),
      storage.listGamesByWeek(week.id),
    ]);
    return { picks, upsets, propList, propPicks, games };
  });
  for (let weekIndex = 0; weekIndex < allWeeks.length; weekIndex++) {
    const week = allWeeks[weekIndex];
    const row = weekRows[weekIndex];
    const picks = row.picks.filter((p) => p.isCorrect != null);
    const upsets = row.upsets.filter((u) => u.result !== "pending");
    const propList = row.propList;
    const propById = new Map(propList.map((pr) => [pr.id, pr]));
    const propPicks = row.propPicks.filter((pp) => pp.pointsEarned != null);
    if (picks.length === 0 && upsets.length === 0 && propPicks.length === 0) continue; // nothing graded this week

    const games = new Map(row.games.map((g) => [g.id, g]));
    const weekPoints = new Map<number, number>(users.map((u) => [u.id, 0]));

    for (const p of picks) {
      const s = stats.get(p.userId);
      const game = games.get(p.gameId);
      if (!s || !game) continue;
      const push = game.atsResult === "push";
      const result = push ? "push" : p.isCorrect ? "win" : "loss";
      addResult(s.overall, result);
      addResult(game.pickType === "ATS" ? s.ats : s.su, result);
      if (game.isMoneyGame) addResult(s.money, result);
      if (week.lockOfWeekEnabled === true && p.isLock) addResult(s.lock, result);
      weekPoints.set(p.userId, (weekPoints.get(p.userId) ?? 0) + (p.pointsEarned ?? 0));
      const list = timeline.get(p.userId) ?? [];
      list.push({ kickoff: game.kickoff, gameId: game.id, correct: !!p.isCorrect, push });
      timeline.set(p.userId, list);
    }
    for (const pp of propPicks) {
      const s = stats.get(pp.userId);
      const prop = propById.get(pp.propId);
      if (!s || !prop) continue;
      addResult(s.props, prop.result === "push" ? "push" : pp.isCorrect ? "win" : "loss");
      s.props.points += pp.pointsEarned!;
      weekPoints.set(pp.userId, (weekPoints.get(pp.userId) ?? 0) + pp.pointsEarned!);
    }
    for (const u of upsets) {
      const s = stats.get(u.userId);
      if (!s) continue;
      addResult(s.upsets, u.result as "win" | "loss" | "push");
      s.upsets.points += u.pointsEarned;
      weekPoints.set(u.userId, (weekPoints.get(u.userId) ?? 0) + u.pointsEarned);
    }

    for (const [userId, pts] of Array.from(weekPoints.entries())) cumulative.set(userId, (cumulative.get(userId) ?? 0) + pts);

    const members = Array.from(stats.values());
    const weekRanks = rankBy(members, (m) => weekPoints.get(m.userId) ?? 0);
    const seasonRanks = rankBy(members, (m) => cumulative.get(m.userId) ?? 0);
    const top = Math.max(...members.map((m) => weekPoints.get(m.userId) ?? 0));
    const topCount = members.filter((m) => (weekPoints.get(m.userId) ?? 0) === top).length;

    for (const m of members) {
      const points = weekPoints.get(m.userId) ?? 0;
      m.weeks.push({ weekId: week.id, points, weekRank: weekRanks.get(m)!, seasonRank: seasonRanks.get(m)! });
      if (points === top && top > 0) {
        if (topCount === 1) m.weeklyWins++;
        else m.weeklyPushes++;
      }
      if (!m.bestWeek || points > m.bestWeek.points) m.bestWeek = { weekId: week.id, points };
    }

    const total = members.reduce((sum, m) => sum + (weekPoints.get(m.userId) ?? 0), 0);
    weeksOut.push({
      id: week.id,
      label: week.label,
      weekNumber: week.weekNumber,
      leagueAverage: members.length > 0 ? Math.round((total / members.length) * 10) / 10 : 0,
    });
  }

  // Streaks skip pushes: they neither extend nor break a run.
  for (const m of Array.from(stats.values())) {
    const list = (timeline.get(m.userId) ?? [])
      .filter((t) => !t.push)
      .sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.gameId - b.gameId);
    let run = 0;
    for (const t of list) {
      run = t.correct ? (run > 0 ? run + 1 : 1) : run < 0 ? run - 1 : -1;
      m.longestStreak = Math.max(m.longestStreak, run);
    }
    m.currentStreak = run;
  }

  return { weeks: weeksOut, members: Array.from(stats.values()) };
}

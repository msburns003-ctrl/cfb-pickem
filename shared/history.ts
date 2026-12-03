// Pure computation for the History tab. No I/O: the server loads the rows and
// passes them in. Everything weekly is data-driven per season (historical_seasons.has_weekly
// plus whatever rows exist), never keyed to specific years.

export interface HistoricalSeason {
  seasonYear: number;
  status: "final" | "no_season";
  hasWeekly: boolean;
  source?: string | null;
  note?: string | null;
}
export interface HistoricalPlayer {
  id: number;
  displayName: string;
  userId?: number | null;
  notes?: string | null;
}
export interface PlayerAlias {
  alias: string;
  playerId: number;
}
export interface HistoricalResult {
  id?: number;
  seasonYear: number;
  playerId: number;
  sourceName?: string | null;
  rank: number;
  regularSeasonPoints?: number | null;
  playoffPoints?: number | null;
  totalPoints: number;
  withdrawn: boolean;
  payout?: number | null;
}
export interface HistoricalWeeklyScore {
  id?: number;
  seasonYear: number;
  weekNumber: number;
  playerId: number;
  points: number;
}

/** Live points from the current season's app standings (graded weeks only). */
export interface CurrentSeasonInput {
  year: number;
  leader?: { name: string; points: number } | null;
  weekly: { weekNumber: number; name: string; userId?: number | null; points: number }[];
}

export interface HistoryInput {
  seasons: HistoricalSeason[];
  players: HistoricalPlayer[];
  results: HistoricalResult[];
  weekly: HistoricalWeeklyScore[];
  current?: CurrentSeasonInput | null;
}

export const NO_SEASON_LABEL = "No season (COVID)";
export const BIG_WEEK_THRESHOLD = 10;
const TOP_N = 10;

export const HISTORY_NOTE =
  "Scoring rules and field sizes varied by year, so career points are not perfectly comparable across seasons. " +
  "Partial seasons (players who withdrew) are counted as played, with the points they had.";
export const WEEKLY_NOTE =
  "Weekly stats only cover seasons with weekly data. An outright weekly win means the strictly highest score that week; " +
  "ties for the top score are not counted as wins. A week a player has no score for is a week they did not play.";

export interface TopFiveEntry {
  place: number;
  player: string;
  playerId: number;
  totalPoints: number;
}

export interface FinishLeaderRow {
  player: string;
  playerId: number;
  titles: number;
  top3: number;
  top5: number;
  top10: number;
  seasonsPlayed: number;
}

export const FINISH_NOTE =
  "Counts use each season's stored rank, and ties share the place (a rank of 3 counts as a top-3 finish). " +
  "Only final seasons count: 2020 (no season) and an in-progress season are excluded.";

export type ChampionRow =
  | { year: number; noSeason: true; label: string }
  | {
      year: number;
      noSeason?: false;
      inProgress?: false;
      champion: string | null;
      champions: string[];
      totalPoints: number | null;
      runnerUp: string | null;
      /** Everyone with a stored rank <= 5 (ties at the cut make this longer than five), ordered by rank then name. */
      topFive: TopFiveEntry[];
    }
  | { year: number; noSeason?: false; inProgress: true; label: string; leader: string | null; leaderPoints: number | null };

export interface AllTimeRow {
  player: string;
  playerId: number;
  isMember: boolean;
  seasonsPlayed: number;
  titles: number;
  titleYears: number[];
  runnerUps: number;
  careerPoints: number;
  avgPoints: number;
  bestFinish: number | null;
  avgFinish: number | null;
  partialSeasons: number;
}

export interface ArchiveSeason {
  year: number;
  noSeason: boolean;
  label: string | null;
  hasWeekly: boolean;
  standings: {
    rank: number;
    player: string;
    regular: number | null;
    playoff: number | null;
    total: number;
    withdrawn: boolean;
    payout: number | null;
  }[];
}

export interface WeeklyRecords {
  /** Seasons that contributed weekly data (includes the in-progress season when it has graded weeks). */
  seasonsCovered: number[];
  bestWeeks: { player: string; season: number; week: number; points: number }[];
  // Definition: outright win = strictly highest score in a (season, week) with at least 2 scores.
  weeklyWins: { player: string; wins: number; seasons: number[] }[];
  tiedTopWeeks: number;
  // Definition (a): longest run of consecutive week numbers, within ONE season, in which the
  // same player had an outright weekly win. A tied top score, someone else's win or a missing
  // week number breaks the run. Only runs of 2+ weeks are listed.
  streaks: { player: string; season: number; length: number; startWeek: number; endWeek: number }[];
  // Definition (c): weeks scoring at least BIG_WEEK_THRESHOLD points, counted per player.
  bigWeeks: { player: string; count: number; weeksPlayed: number; seasons: number[] }[];
  bigWeekThreshold: number;
  note: string;
}

export interface CalloutLeaders {
  names: string[];
  value: number;
}

/** Highlight stats for the top of the History tab. 2020 and in-progress seasons are excluded. Ties include every name, A–Z. */
export interface HistoryCallouts {
  reigningChamp: { names: string[]; year: number; points: number } | null;
  mostTitles: CalloutLeaders | null;
  mostTop5: CalloutLeaders | null;
  mostTop10: CalloutLeaders | null;
  allTimePoints: CalloutLeaders | null;
}

export interface HistoryData {
  note: string;
  champions: ChampionRow[];
  allTime: AllTimeRow[];
  finishLeaders: FinishLeaderRow[];
  finishNote: string;
  callouts: HistoryCallouts;
  archive: ArchiveSeason[];
  weeklyRecords: WeeklyRecords;
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const byName = (a: string, b: string) => a.localeCompare(b);

function leadersOf<T>(rows: T[], valueOf: (row: T) => number, nameOf: (row: T) => string): CalloutLeaders | null {
  if (rows.length === 0) return null;
  const value = Math.max(...rows.map(valueOf));
  const names = rows.filter((row) => valueOf(row) === value).map(nameOf).sort(byName);
  return { names, value };
}

export function computeCallouts(champions: ChampionRow[], finishLeaders: FinishLeaderRow[], allTime: AllTimeRow[]): HistoryCallouts {
  // champions is year-ascending; skip COVID and the in-progress year so the latest final season is the reigning title.
  const completed = champions.filter((c): c is Extract<ChampionRow, { topFive: unknown }> => !("noSeason" in c && c.noSeason) && !("inProgress" in c && c.inProgress));
  const latest = completed.at(-1);
  const reigningChamp =
    latest && latest.champions.length && latest.totalPoints != null
      ? { names: [...latest.champions].sort(byName), year: latest.year, points: latest.totalPoints }
      : null;
  return {
    reigningChamp,
    mostTitles: leadersOf(finishLeaders, (f) => f.titles, (f) => f.player),
    mostTop5: leadersOf(finishLeaders, (f) => f.top5, (f) => f.player),
    mostTop10: leadersOf(finishLeaders, (f) => f.top10, (f) => f.player),
    allTimePoints: leadersOf(allTime, (r) => r.careerPoints, (r) => r.player),
  };
}

export function computeHistory(input: HistoryInput): HistoryData {

  const seasons = [...input.seasons].sort((a, b) => a.seasonYear - b.seasonYear);
  const seasonByYear = new Map(seasons.map((s) => [s.seasonYear, s]));
  const nameById = new Map(input.players.map((p) => [p.id, p.displayName]));
  const playerById = new Map(input.players.map((p) => [p.id, p]));
  const nameOf = (id: number) => nameById.get(id) ?? `Player ${id}`;

  // Only results from played (final) seasons count.
  const resultsByYear = new Map<number, HistoricalResult[]>();
  for (const r of input.results) {
    if (seasonByYear.get(r.seasonYear)?.status !== "final") continue;
    const list = resultsByYear.get(r.seasonYear) ?? [];
    list.push(r);
    resultsByYear.set(r.seasonYear, list);
  }
  const sortedResults = (year: number) =>
    [...(resultsByYear.get(year) ?? [])].sort((a, b) => a.rank - b.rank || byName(nameOf(a.playerId), nameOf(b.playerId)));

  // ---- Champions ----
  const champions: ChampionRow[] = seasons.map((s): ChampionRow => {
    if (s.status === "no_season") return { year: s.seasonYear, noSeason: true, label: NO_SEASON_LABEL };
    const rows = sortedResults(s.seasonYear);
    const winners = rows.filter((r) => r.rank === 1);
    const second = rows.filter((r) => r.rank === 2);
    const names = winners.map((r) => nameOf(r.playerId));
    return {
      year: s.seasonYear,
      champion: names.length ? names.join(" & ") : null,
      champions: names,
      totalPoints: winners.length ? winners[0].totalPoints : null,
      runnerUp: second.length ? second.map((r) => nameOf(r.playerId)).join(" & ") : null,
      topFive: rows
        .filter((r) => r.rank <= 5)
        .map((r) => ({ place: r.rank, player: nameOf(r.playerId), playerId: r.playerId, totalPoints: r.totalPoints })),
    };
  });
  const current = input.current && !seasonByYear.has(input.current.year) ? input.current : null;
  if (current) {
    champions.push({
      year: current.year,
      inProgress: true,
      label: "In progress",
      leader: current.leader?.name ?? null,
      leaderPoints: current.leader?.points ?? null,
    });
  }

  // ---- All-time ----
  const acc = new Map<number, { ranks: number[]; titleYears: number[]; runnerUps: number; points: number; partial: number }>();
  for (const [year, rows] of Array.from(resultsByYear.entries())) {
    for (const r of rows) {
      const a = acc.get(r.playerId) ?? { ranks: [], titleYears: [], runnerUps: 0, points: 0, partial: 0 };
      a.ranks.push(r.rank);
      a.points += r.totalPoints;
      if (r.rank === 1) a.titleYears.push(year);
      if (r.rank === 2) a.runnerUps++;
      if (r.withdrawn) a.partial++;
      acc.set(r.playerId, a);
    }
  }
  const allTime: AllTimeRow[] = Array.from(acc.entries())
    .map(([playerId, a]) => ({
      player: nameOf(playerId),
      playerId,
      isMember: playerById.get(playerId)?.userId != null,
      seasonsPlayed: a.ranks.length,
      titles: a.titleYears.length,
      titleYears: a.titleYears.sort((x, y) => x - y),
      runnerUps: a.runnerUps,
      careerPoints: a.points,
      avgPoints: r1(a.points / a.ranks.length),
      bestFinish: a.ranks.length ? Math.min(...a.ranks) : null,
      avgFinish: a.ranks.length ? r1(a.ranks.reduce((s, x) => s + x, 0) / a.ranks.length) : null,
      partialSeasons: a.partial,
    }))
    .sort((x, y) => y.careerPoints - x.careerPoints || byName(x.player, y.player));

  // ---- Finish leaderboard (final seasons only; resultsByYear already excludes 2020 and in-progress) ----
  const fin = new Map<number, FinishLeaderRow>();
  for (const rows of Array.from(resultsByYear.values())) {
    for (const r of rows) {
      const f = fin.get(r.playerId) ?? { player: nameOf(r.playerId), playerId: r.playerId, titles: 0, top3: 0, top5: 0, top10: 0, seasonsPlayed: 0 };
      f.seasonsPlayed++;
      if (r.rank <= 1) f.titles++;
      if (r.rank <= 3) f.top3++;
      if (r.rank <= 5) f.top5++;
      if (r.rank <= 10) f.top10++;
      fin.set(r.playerId, f);
    }
  }
  const finishLeaders = Array.from(fin.values())
    .filter((f) => f.top10 > 0)
    .sort((a, b) => b.top3 - a.top3 || b.top5 - a.top5 || b.top10 - a.top10 || b.titles - a.titles || byName(a.player, b.player));

  // ---- Archive (newest first) ----
  const archive: ArchiveSeason[] = [...seasons]
    .sort((a, b) => b.seasonYear - a.seasonYear)
    .map((s) => ({
      year: s.seasonYear,
      noSeason: s.status === "no_season",
      label: s.status === "no_season" ? NO_SEASON_LABEL : null,
      hasWeekly: s.hasWeekly,
      standings: sortedResults(s.seasonYear).map((r) => ({
        rank: r.rank,
        player: nameOf(r.playerId),
        regular: r.regularSeasonPoints ?? null,
        playoff: r.playoffPoints ?? null,
        total: r.totalPoints,
        withdrawn: r.withdrawn,
        payout: r.payout ?? null,
      })),
    }));

  // ---- Weekly records ----
  type Score = { player: string; season: number; week: number; points: number };
  const scores: Score[] = [];
  for (const w of input.weekly) {
    const s = seasonByYear.get(w.seasonYear);
    if (!s || s.status !== "final" || !s.hasWeekly) continue;
    scores.push({ player: nameOf(w.playerId), season: w.seasonYear, week: w.weekNumber, points: w.points });
  }
  if (current) {
    // Link live members to their historical display name when they have one.
    const nameByUser = new Map(input.players.filter((p) => p.userId != null).map((p) => [p.userId as number, p.displayName]));
    for (const w of current.weekly) {
      const player = (w.userId != null ? nameByUser.get(w.userId) : undefined) ?? w.name;
      scores.push({ player, season: current.year, week: w.weekNumber, points: w.points });
    }
  }
  const weeklyRecords = computeWeeklyRecords(scores);

  return { note: HISTORY_NOTE, champions, allTime, finishLeaders, finishNote: FINISH_NOTE, callouts: computeCallouts(champions, finishLeaders, allTime), archive, weeklyRecords };
}

function computeWeeklyRecords(
  scores: { player: string; season: number; week: number; points: number }[],
): WeeklyRecords {
  const seasonsCovered = Array.from(new Set(scores.map((s) => s.season))).sort((a, b) => a - b);

  const bestWeeks = [...scores]
    .sort((a, b) => b.points - a.points || a.season - b.season || a.week - b.week || byName(a.player, b.player))
    .slice(0, TOP_N);

  // Group by (season, week).
  const groups = new Map<string, typeof scores>();
  for (const s of scores) {
    const k = `${s.season}:${s.week}`;
    const g = groups.get(k) ?? [];
    g.push(s);
    groups.set(k, g);
  }

  // winnerBySeason: season -> week -> outright winner
  const winnerBySeason = new Map<number, Map<number, string>>();
  const wins = new Map<string, { wins: number; seasons: Set<number> }>();
  let tiedTopWeeks = 0;
  for (const g of Array.from(groups.values())) {
    if (g.length < 2) continue; // nobody to beat
    const top = Math.max(...g.map((s) => s.points));
    const leaders = g.filter((s) => s.points === top);
    if (leaders.length > 1) {
      tiedTopWeeks++;
      continue;
    }
    const w = leaders[0];
    const entry = wins.get(w.player) ?? { wins: 0, seasons: new Set<number>() };
    entry.wins++;
    entry.seasons.add(w.season);
    wins.set(w.player, entry);
    const m = winnerBySeason.get(w.season) ?? new Map<number, string>();
    m.set(w.week, w.player);
    winnerBySeason.set(w.season, m);
  }
  const weeklyWins = Array.from(wins.entries())
    .map(([player, e]) => ({ player, wins: e.wins, seasons: Array.from(e.seasons).sort((a, b) => a - b) }))
    .sort((a, b) => b.wins - a.wins || byName(a.player, b.player));

  // Streaks of outright wins within a season, over consecutive week numbers.
  const streaks: WeeklyRecords["streaks"] = [];
  for (const [season, byWeek] of Array.from(winnerBySeason.entries())) {
    const weekNums = Array.from(byWeek.keys()).sort((a, b) => a - b);
    let runStart: number | null = null;
    let prevWeek: number | null = null;
    let runPlayer: string | null = null;
    const flush = () => {
      if (runStart != null && prevWeek != null && runPlayer != null && prevWeek - runStart + 1 >= 2) {
        streaks.push({ player: runPlayer, season, length: prevWeek - runStart + 1, startWeek: runStart, endWeek: prevWeek });
      }
    };
    for (const wk of weekNums) {
      const p = byWeek.get(wk)!;
      if (runPlayer === p && prevWeek != null && wk === prevWeek + 1) {
        prevWeek = wk;
      } else {
        flush();
        runStart = wk;
        prevWeek = wk;
        runPlayer = p;
      }
    }
    flush();
  }
  streaks.sort((a, b) => b.length - a.length || a.season - b.season || a.startWeek - b.startWeek || byName(a.player, b.player));

  // Big weeks.
  const big = new Map<string, { count: number; played: number; seasons: Set<number> }>();
  for (const s of scores) {
    const e = big.get(s.player) ?? { count: 0, played: 0, seasons: new Set<number>() };
    e.played++;
    if (s.points >= BIG_WEEK_THRESHOLD) {
      e.count++;
      e.seasons.add(s.season);
    }
    big.set(s.player, e);
  }
  const bigWeeks = Array.from(big.entries())
    .filter(([, e]) => e.count > 0)
    .map(([player, e]) => ({ player, count: e.count, weeksPlayed: e.played, seasons: Array.from(e.seasons).sort((a, b) => a - b) }))
    .sort((a, b) => b.count - a.count || byName(a.player, b.player))
    .slice(0, TOP_N);

  return {
    seasonsCovered,
    bestWeeks,
    weeklyWins,
    tiedTopWeeks,
    streaks: streaks.slice(0, 5),
    bigWeeks,
    bigWeekThreshold: BIG_WEEK_THRESHOLD,
    note: WEEKLY_NOTE,
  };
}

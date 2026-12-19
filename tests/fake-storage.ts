// In-memory stand-in for server/storage.ts so tests never touch Supabase.
// Tests mock "../server/storage" with `fake` and fill `db` directly.
import type { HistoricalPlayer, HistoricalResult, HistoricalSeason, HistoricalWeeklyScore, PlayerAlias } from "@shared/history";
import type { CristoBallEntry, CristoBallResults, Game, Pick, PlayoffPotEntry, Prop, PropPick, UpsetPick, User, Week } from "@shared/schema";

export const db = {
  users: [] as User[],
  weeks: [] as Week[],
  games: [] as Game[],
  picks: [] as Pick[],
  upsets: [] as UpsetPick[],
  props: [] as Prop[],
  propPicks: [] as PropPick[],
  cristoBallResults: undefined as CristoBallResults | undefined,
  cristoBallEntries: [] as CristoBallEntry[],
  historySeasons: [] as HistoricalSeason[],
  historyPlayers: [] as HistoricalPlayer[],
  historyAliases: [] as PlayerAlias[],
  historyResults: [] as HistoricalResult[],
  historyWeekly: [] as HistoricalWeeklyScore[],
  playoffPot: [] as PlayoffPotEntry[],
};

let nextId = 1000;

export function resetDb() {
  db.users = [];
  db.weeks = [];
  db.games = [];
  db.picks = [];
  db.upsets = [];
  db.props = [];
  db.propPicks = [];
  db.cristoBallResults = undefined;
  db.cristoBallEntries = [];
  db.historySeasons = [];
  db.historyPlayers = [];
  db.historyAliases = [];
  db.historyResults = [];
  db.historyWeekly = [];
  db.playoffPot = [];
}

function update<T extends { id: number }>(rows: T[], id: number, fields: Partial<T>): T | undefined {
  const row = rows.find((r) => r.id === id);
  if (row) Object.assign(row, fields);
  return row;
}

const gameIdsOfWeek = (weekId: number) => new Set(db.games.filter((g) => g.weekId === weekId).map((g) => g.id));

export const fake = {
  listHistoricalSeasons: async () => db.historySeasons.map((r) => ({ ...r })),
  listHistoricalPlayers: async () => db.historyPlayers.map((r) => ({ ...r })),
  listPlayerAliases: async () => db.historyAliases.map((r) => ({ ...r })),
  listHistoricalResults: async () => db.historyResults.map((r) => ({ ...r })),
  listHistoricalWeeklyScores: async () => db.historyWeekly.map((r) => ({ ...r })),

  listUsers: async () => db.users.map((u) => ({ ...u })),
  getUserByEmail: async (email: string) => db.users.find((u) => u.email === email),
  getUserByToken: async (token: string) => db.users.find((u) => !!token && u.authToken === token),
  getUser: async (id: number) => db.users.find((u) => u.id === id),
  updateUser: async (id: number, fields: Partial<User>) => update(db.users, id, fields),
  listPlayoffPotEntries: async (seasonYear: number) =>
    db.playoffPot.filter((e) => e.seasonYear === seasonYear).map((e) => ({ ...e, extraAmount: e.extraAmount ?? 0 })),
  setPlayoffPotPaid: async (userId: number, seasonYear: number, paid: boolean) => {
    const existing = db.playoffPot.find((e) => e.userId === userId && e.seasonYear === seasonYear);
    if (existing) {
      existing.paid = paid;
      existing.extraAmount = existing.extraAmount ?? 0;
      return { ...existing };
    }
    const created: PlayoffPotEntry = { id: nextId++, userId, seasonYear, paid, extraAmount: 0 };
    db.playoffPot.push(created);
    return { ...created };
  },
  setPlayoffPotExtra: async (userId: number, seasonYear: number, extraAmount: number) => {
    const existing = db.playoffPot.find((e) => e.userId === userId && e.seasonYear === seasonYear);
    if (existing) {
      existing.extraAmount = extraAmount;
      return { ...existing };
    }
    const created: PlayoffPotEntry = { id: nextId++, userId, seasonYear, paid: false, extraAmount };
    db.playoffPot.push(created);
    return { ...created };
  },

  listWeeks: async () => [...db.weeks].sort((a, b) => b.seasonYear - a.seasonYear || b.weekNumber - a.weekNumber),
  getWeek: async (id: number) => db.weeks.find((w) => w.id === id),
  createWeek: async (week: Partial<Week>) => {
    const created = { id: nextId++, moneyGameCount: 2, status: "setup", payoutAmount: null, payoutPaid: false, moneyGamesAssigned: false, upsetPickEnabled: true, lockOfWeekEnabled: false, propLockTime: null, isPlayoff: false, ...week } as Week;
    db.weeks.push(created);
    return created;
  },
  updateWeek: async (id: number, fields: Partial<Week>) => update(db.weeks, id, fields),

  listGamesByWeek: async (weekId: number) =>
    db.games
      .filter((g) => g.weekId === weekId)
      .sort((a, b) => a.kickoff.localeCompare(b.kickoff) || a.sortOrder - b.sortOrder)
      .map((g) => ({ ...g })),
  createGames: async (games: Partial<Game>[]) =>
    games.map((g) => {
      const created = { id: nextId++, awayScore: null, homeScore: null, winner: null, atsResult: null, isMoneyGame: false, pointValue: null, isWagerGame: false, ...g } as Game;
      db.games.push(created);
      return created;
    }),
  updateGame: async (id: number, fields: Partial<Game>) => update(db.games, id, fields),
  batchUpdateGames: async (updates: Array<{ id: number } & Partial<Game>>) => {
    updates.forEach(({ id, ...f }) => update(db.games, id, f));
  },

  listPicksByWeek: async (weekId: number) => {
    const ids = gameIdsOfWeek(weekId);
    return db.picks.filter((p) => ids.has(p.gameId)).map((p) => ({ ...p }));
  },
  listPicksByUser: async (userId: number, weekId: number) => {
    const ids = gameIdsOfWeek(weekId);
    return db.picks.filter((p) => p.userId === userId && ids.has(p.gameId));
  },
  getGame: async (id: number) => db.games.find((g) => g.id === id),
  getPick: async (gameId: number, userId: number) => db.picks.find((p) => p.gameId === gameId && p.userId === userId),
  // Like the real upsert, only the columns it is given change, so is_lock survives a team change.
  upsertPick: async (input: { gameId: number; userId: number; selectedTeam: string; submittedAt: string }) => {
    const existing = db.picks.find((p) => p.gameId === input.gameId && p.userId === input.userId);
    if (existing) return Object.assign(existing, input);
    return pick({ id: nextId++, ...input });
  },
  setPickWager: async (gameId: number, userId: number, wager: number) => {
    const existing = db.picks.find((p) => p.gameId === gameId && p.userId === userId);
    if (existing) existing.wager = wager;
    return existing;
  },
  setPickLock: async (weekId: number, userId: number, gameId: number | null) => {
    const ids = gameIdsOfWeek(weekId);
    for (const p of db.picks) if (p.userId === userId && ids.has(p.gameId)) p.isLock = p.gameId === gameId;
  },
  getUpsetPick: async (weekId: number, userId: number) => db.upsets.find((u) => u.weekId === weekId && u.userId === userId),
  upsertUpsetPick: async (input: Omit<UpsetPick, "id" | "result" | "pointsEarned">) => {
    const created = { id: nextId++, result: "pending", pointsEarned: 0, ...input } as UpsetPick;
    db.upsets.push(created);
    return created;
  },
  batchUpdatePicks: async (updates: Array<{ id: number } & Partial<Pick>>) => {
    updates.forEach(({ id, ...f }) => update(db.picks, id, f));
  },

  listUpsetPicksByWeek: async (weekId: number) => db.upsets.filter((u) => u.weekId === weekId).map((u) => ({ ...u })),
  batchUpdateUpsetPicks: async (updates: Array<{ id: number } & Partial<UpsetPick>>) => {
    updates.forEach(({ id, ...f }) => update(db.upsets, id, f));
  },

  listPropsByWeek: async (weekId: number) => db.props.filter((p) => p.weekId === weekId).sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id).map((p) => ({ ...p })),
  getProp: async (id: number) => db.props.find((p) => p.id === id),
  createProp: async (prop: Partial<Prop> & { weekId: number }) => {
    const created = { id: nextId++, gameId: null, team: null, points: 1, sortOrder: 0, actualValue: null, result: "pending", source: null, ...prop } as Prop;
    db.props.push(created);
    return created;
  },
  updateProp: async (id: number, fields: Partial<Prop>) => update(db.props, id, fields),
  deleteProp: async (id: number) => {
    db.props = db.props.filter((p) => p.id !== id);
  },
  listPropPicksByWeek: async (weekId: number) => {
    const ids = new Set(db.props.filter((p) => p.weekId === weekId).map((p) => p.id));
    return db.propPicks.filter((pp) => ids.has(pp.propId)).map((pp) => ({ ...pp }));
  },
  listPropPicksByProp: async (propId: number) => db.propPicks.filter((pp) => pp.propId === propId).map((pp) => ({ ...pp })),
  upsertPropPick: async (input: { propId: number; userId: number; selection: "over" | "under"; submittedAt: string }) => {
    const existing = db.propPicks.find((pp) => pp.propId === input.propId && pp.userId === input.userId);
    if (existing) return Object.assign(existing, input);
    return propPick({ id: nextId++, ...input });
  },
  batchUpdatePropPicks: async (updates: Array<{ id: number } & Partial<PropPick>>) => {
    updates.forEach(({ id, ...f }) => update(db.propPicks, id, f));
  },

  getCristoBallResults: async () => (db.cristoBallResults ? { ...db.cristoBallResults } : undefined),
  listCristoBallEntries: async () => db.cristoBallEntries.map((e) => ({ ...e })),
  getCristoBallEntry: async (userId: number, _seasonYear: number) => {
    const entry = db.cristoBallEntries.find((e) => e.userId === userId);
    return entry ? { ...entry } : undefined;
  },
};

// Builders with sensible Cristo-Ball defaults.
export function cristoBallResults(fields: Partial<CristoBallResults> & { seasonYear: number }): CristoBallResults {
  const r: CristoBallResults = {
    id: nextId++,
    actualPicks: {},
    actualSeasonAnswers: {},
    actualChoicePicks: {},
    actualWinTotals: {},
    actualNationalChamp: null,
    actualPlayoffTeams: [],
    actualHeisman: null,
    gradedAt: null,
    lockDeadline: null,
    ...fields,
  };
  db.cristoBallResults = r;
  return r;
}

export function cristoBallEntry(fields: Partial<CristoBallEntry> & { id: number; userId: number }): CristoBallEntry {
  const e: CristoBallEntry = {
    seasonYear: 2026,
    picks: {},
    seasonAnswers: {},
    choicePicks: {},
    winTotalPicks: {},
    nationalChampPick: null,
    playoffPicks: [],
    heismanPick: null,
    pointsEarned: null,
    pointsBreakdown: null,
    submittedAt: "2026-08-28T16:00:00.000Z",
    updatedAt: "2026-08-28T16:00:00.000Z",
    ...fields,
  };
  db.cristoBallEntries.push(e);
  return e;
}

export function week(fields: Partial<Week> & { id: number }): Week {
  const w: Week = {
    seasonYear: 2026,
    weekNumber: fields.id,
    label: `Week ${fields.id}`,
    pickDeadline: "2026-10-24T16:00:00.000Z",
    moneyGameCount: 1,
    status: "open",
    payoutAmount: null,
    payoutPaid: false,
    moneyGamesAssigned: true,
    isPlayoff: false,
    ...fields,
  };
  db.weeks.push(w);
  return w;
}

export function game(fields: Partial<Game> & { id: number; weekId: number; awayTeam: string; homeTeam: string; favoriteTeam: string; spread: number }): Game {
  const g: Game = {
    sourceFixtureId: null,
    awayRank: null,
    homeRank: null,
    kickoff: "2026-10-24T19:30:00.000Z",
    broadcast: null,
    pickType: Math.abs(fields.spread) > 5.5 ? "ATS" : "SU",
    isSelected: true,
    sortOrder: fields.id,
    status: "scheduled",
    awayScore: null,
    homeScore: null,
    winner: null,
    atsResult: null,
    isMoneyGame: false,
    pointValue: null,
    isWagerGame: false,
    ...fields,
  };
  db.games.push(g);
  return g;
}

export function pick(fields: Partial<Pick> & { id: number; gameId: number; userId: number; selectedTeam: string }): Pick {
  const p: Pick = { isCorrect: null, pointsEarned: null, isLock: false, submittedAt: "2026-10-24T12:00:00.000Z", ...fields };
  db.picks.push(p);
  return p;
}

export function user(fields: Partial<User> & { id: number; name: string }): User {
  const u: User = {
    email: `${fields.name.toLowerCase().replace(/\s+/g, "")}@example.com`,
    passwordHash: "x:y",
    isAdmin: false,
    authToken: null,
    mustChangePassword: false,
    hiddenFromGrid: false,
    ...fields,
  };
  db.users.push(u);
  return u;
}

export function prop(fields: Partial<Prop> & { id: number; weekId: number }): Prop {
  const p: Prop = {
    gameId: null,
    playerName: "Arch Manning",
    team: "Texas",
    statLabel: "Passing Yards",
    line: 194.5,
    points: 1,
    sortOrder: fields.id,
    actualValue: null,
    result: "pending",
    source: null,
    ...fields,
  };
  db.props.push(p);
  return p;
}

export function propPick(fields: Partial<PropPick> & { id: number; propId: number; userId: number; selection: "over" | "under" }): PropPick {
  const p: PropPick = { isCorrect: null, pointsEarned: null, submittedAt: "2026-12-03T12:00:00.000Z", ...fields };
  db.propPicks.push(p);
  return p;
}

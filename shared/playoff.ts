// College Football Playoff side pot.
//
// Playoff points are the sum of graded game picks (`picks.points_earned`) in
// weeks marked `isPlayoff` for the current season. Each game's points are its
// existing `games.point_value` (round 1 = 2, quarterfinals = 3, semifinals = 4,
// national title = 5), already written onto the pick when the week is graded.
// Upset picks and player props are not part of the pot. Season standings are
// untouched: those same pick points already count there for every week.

export const PLAYOFF_POT_SEED = 300;
export const PLAYOFF_POT_BUY_IN = 30;

/** Whole dollars of extra pot money. Missing, negative, or fractional values count as $0. */
export function playoffExtraAmount(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : 0;
}

/** Commissioner seed plus $30 for each paid player, plus any extra contributions. */
export function playoffPotTotal(paidCount: number, extraTotal = 0): number {
  return PLAYOFF_POT_SEED + PLAYOFF_POT_BUY_IN * paidCount + playoffExtraAmount(extraTotal);
}

export interface PlayoffStandingPlayer {
  userId: number;
  name: string;
  paid: boolean;
  /** Extra dollars this member added on top of the $30 buy-in. Missing is $0. */
  extraAmount?: number | null;
}

export interface PlayoffStandingPick {
  userId: number;
  pointsEarned: number | null;
  isCorrect: boolean | null;
}

export interface PlayoffStandingWeek {
  seasonYear: number;
  /** Missing or false is a regular week. Only `true` counts. */
  isPlayoff?: boolean | null;
  picks: PlayoffStandingPick[];
}

export interface PlayoffStandingRow {
  userId: number;
  name: string;
  playoffPoints: number;
  correctPicks: number;
  paid: boolean;
  rank: number;
  /** Paid, and tied for the most playoff points among paid players. */
  potLeader: boolean;
}

/** A member whose `extraAmount` is above $0. Sorted highest amount first, then name. */
export interface PlayoffExtraContributor {
  userId: number;
  name: string;
  extraAmount: number;
}

export interface PlayoffStandings {
  seasonYear: number;
  pot: {
    seed: number;
    buyIn: number;
    paidCount: number;
    extraTotal: number;
    extraContributors: PlayoffExtraContributor[];
    total: number;
  };
  rows: PlayoffStandingRow[];
}

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

/** Members with extra pot dollars, highest amount first, then alphabetically by name. */
export function playoffExtraContributors(players: PlayoffStandingPlayer[]): PlayoffExtraContributor[] {
  return players
    .map((player) => ({
      userId: player.userId,
      name: player.name,
      extraAmount: playoffExtraAmount(player.extraAmount),
    }))
    .filter((player) => player.extraAmount > 0)
    .sort((a, b) => b.extraAmount - a.extraAmount || a.name.localeCompare(b.name) || a.userId - b.userId);
}

/**
 * Pot breakdown line. No extras stays `$300 from the commissioner + N players × $30`.
 * Each extra is named: `+ $50 extra from Rob`. Several extras list each person.
 */
export function playoffPotMathLine(pot: PlayoffStandings["pot"]): string {
  const paid = `${money(pot.seed)} from the commissioner + ${pot.paidCount} ${pot.paidCount === 1 ? "player" : "players"} × ${money(pot.buyIn)}`;
  const extras = pot.extraContributors ?? [];
  if (extras.length === 0) {
    return (pot.extraTotal ?? 0) > 0 ? `${paid} + ${money(pot.extraTotal)} extra` : paid;
  }
  return paid + extras.map((contributor) => ` + ${money(contributor.extraAmount)} extra from ${contributor.name}`).join("");
}

/**
 * Ranks every player on playoff points. Ties share a rank (no tiebreaker),
 * same as season standings. The pot leader is the paid player (or players,
 * on a tie) with the most playoff points — an unpaid leader of the board
 * does not take the pot.
 */
export function computePlayoffStandings(input: {
  seasonYear: number;
  players: PlayoffStandingPlayer[];
  weeks: PlayoffStandingWeek[];
}): PlayoffStandings {
  const totals = new Map<number, { points: number; correct: number }>();
  for (const player of input.players) totals.set(player.userId, { points: 0, correct: 0 });

  for (const week of input.weeks) {
    if (week.seasonYear !== input.seasonYear || week.isPlayoff !== true) continue;
    for (const pick of week.picks) {
      const total = totals.get(pick.userId);
      if (!total || pick.pointsEarned == null) continue;
      total.points += pick.pointsEarned;
      if (pick.isCorrect === true) total.correct += 1;
    }
  }

  const rows: PlayoffStandingRow[] = input.players.map((player) => {
    const total = totals.get(player.userId)!;
    return {
      userId: player.userId,
      name: player.name,
      playoffPoints: total.points,
      correctPicks: total.correct,
      paid: player.paid,
      rank: 0,
      potLeader: false,
    };
  });

  rows.sort((a, b) => b.playoffPoints - a.playoffPoints || a.name.localeCompare(b.name) || a.userId - b.userId);

  let currentRank = 0;
  let previousPoints: number | null = null;
  let position = 0;
  for (const row of rows) {
    position += 1;
    if (previousPoints === null || row.playoffPoints !== previousPoints) {
      currentRank = position;
      previousPoints = row.playoffPoints;
    }
    row.rank = currentRank;
  }

  const paidRows = rows.filter((row) => row.paid);
  const bestPaid = paidRows.length === 0 ? null : Math.max(...paidRows.map((row) => row.playoffPoints));
  if (bestPaid !== null) {
    for (const row of rows) row.potLeader = row.paid && row.playoffPoints === bestPaid;
  }

  const paidCount = paidRows.length;
  const extraContributors = playoffExtraContributors(input.players);
  const extraTotal = extraContributors.reduce((sum, contributor) => sum + contributor.extraAmount, 0);
  return {
    seasonYear: input.seasonYear,
    pot: {
      seed: PLAYOFF_POT_SEED,
      buyIn: PLAYOFF_POT_BUY_IN,
      paidCount,
      extraTotal,
      extraContributors,
      total: playoffPotTotal(paidCount, extraTotal),
    },
    rows,
  };
}

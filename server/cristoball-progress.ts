import {
  CRISTO_BALL_CATEGORIES,
  CRISTO_BALL_CHOICE_QUESTIONS,
  CRISTO_BALL_HEISMAN_POINTS,
  CRISTO_BALL_NATIONAL_CHAMP_POINTS,
  CRISTO_BALL_PLAYOFF_TEAM_COUNT,
  CRISTO_BALL_PLAYOFF_TEAM_POINTS,
  CRISTO_BALL_SEASON_QUESTIONS,
  CRISTO_BALL_WIN_TOTALS,
  type CristoBallEntry,
  type CristoBallResults,
} from "@shared/schema";
import type {
  CristoBallOpenPick,
  CristoBallPickCount,
  CristoBallProgressItem,
  CristoBallProgressPlayer,
  CristoBallProgressResponse,
  CristoBallProgressSection,
} from "@shared/cristoball-progress";
import { gradeCristoBallEntry } from "./scoring";
import { TEAM_ALIASES, type CristoBallContenders } from "./cristoball-config";

/*
 * Builds the Cristo-Ball progress view: what is decided, what is still open,
 * and for each player how many points they have now and the most they could
 * still finish with.
 *
 * "Still alive" is deliberately generous. A pick counts as alive if it can
 * still happen as far as the real-world facts in `contenders` go (team still
 * in the playoff, Heisman finalist, one Final Four team per bracket branch).
 * Typed answers are matched leniently ("Ohio St", "Darien Mensah ") so the
 * view reflects what people meant. Official scoring (gradeCristoBallEntry)
 * is unchanged and still needs the admin's entered answer to match the pick.
 */

const clean = (s: string | null | undefined) =>
  (s ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\bst\b/g, "state")
    .replace(/\s+/g, " ")
    .trim();

function distance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
  }
  return dp[a.length][b.length];
}

/** Maps typed team text to a team in `teams`, or null if it isn't one of them. */
export function matchTeam(raw: string | null | undefined, teams: readonly string[]): string | null {
  let c = clean(raw);
  if (!c) return null;
  if (c in TEAM_ALIASES) {
    const aliased = TEAM_ALIASES[c];
    if (aliased === null) return null;
    c = aliased;
  }
  const byClean = teams.map((t) => [t, clean(t)] as const);
  const exact = byClean.find(([, ct]) => ct === c);
  if (exact) return exact[0];
  // "Oregon Ducks" -> Oregon: a team name followed by more words.
  const prefix = byClean.filter(([, ct]) => c.startsWith(`${ct} `)).sort((a, b) => b[1].length - a[1].length)[0];
  return prefix ? prefix[0] : null;
}

/** Maps typed Heisman text ("Mensah", "Darien Mensah ") to a finalist by last name. */
export function matchFinalist(raw: string | null | undefined, finalists: readonly string[]): string | null {
  const tokens = clean(raw).split(" ").filter(Boolean);
  if (tokens.length === 0) return null;
  for (const f of finalists) {
    const last = clean(f).split(" ").pop()!;
    if (tokens.some((t) => t === last || (last.length >= 5 && t.length >= 5 && distance(t, last) <= 1))) return f;
  }
  return null;
}

/** Short names for the yes/no questions, for compact per-player lists. */
const SHORT_LABELS: Record<string, string> = {
  georgiaDrivingViolation: "Georgia driving incident",
  power4CoachFired: "Power 4 coach fired",
  secCfpChampGame: "SEC team in title game",
  kiffinTenWins: "Kiffin 10+ wins",
  lsuOleMissFight: "LSU-Ole Miss fight",
  uncWinningRecord: "UNC winning record",
  archManningHeisman: "Arch Manning finalist",
  pac12Top25: "Pac-12 team in Top 25",
  top10sMissPlayoff: "3+ top-10 teams miss CFP",
  mcafeeSuspended: "McAfee suspended",
  nonQbHeisman: "Non-QB wins Heisman",
  rivalryCloseGame: "Rivalry decided by 3 or less",
  freshmanRbWrLeadsYards: "Freshman leads in yards",
};

const tidy = (s: string) => s.trim().replace(/\s+/g, " ");

function countPicks(values: string[], keys: string[], alive: (k: string) => boolean, otherLabel: string): CristoBallPickCount[] {
  const counts = new Map<string, number>(keys.map((k) => [k, 0]));
  let other = 0;
  for (const v of values) {
    if (counts.has(v)) counts.set(v, counts.get(v)! + 1);
    else other += 1;
  }
  const out = keys.map((k) => ({ label: k, count: counts.get(k)!, alive: alive(k) })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  if (other > 0) out.push({ label: otherLabel, count: other, alive: false });
  return out;
}

export interface CristoBallProgressInput {
  seasonYear: number;
  results: CristoBallResults;
  entries: CristoBallEntry[];
  users: { id: number; name: string }[];
  contenders?: CristoBallContenders;
}

export function buildCristoBallProgress({ seasonYear, results, entries, users, contenders = {} }: CristoBallProgressInput): CristoBallProgressResponse {
  const notes = contenders.notes ?? {};
  const names = new Map(users.map((u) => [u.id, u.name]));
  const teams = contenders.teams;
  const branches = contenders.branches ?? [];
  const finalists = contenders.heismanFinalists;

  // ---- Final Four / champion state ----
  const actualFour = (results.actualPlayoffTeams ?? []).map(tidy).filter(Boolean);
  const fourDecided = actualFour.length;
  const slotsLeft = Math.max(0, CRISTO_BALL_PLAYOFF_TEAM_COUNT - fourDecided);
  const champDecided = !!results.actualNationalChamp?.trim();
  const heismanDecided = !!results.actualHeisman?.trim();

  const branchOf = (team: string): number => branches.findIndex((b) => b.includes(team));
  // Branches already settled by an entered Final Four team: only that team is alive there.
  const settledBranch = new Map<number, string>();
  for (const t of actualFour) {
    const canon = teams ? matchTeam(t, teams) : null;
    const idx = canon ? branchOf(canon) : -1;
    if (canon && idx >= 0) settledBranch.set(idx, canon);
  }
  const actualFourCanon = new Set(actualFour.map((t) => (teams ? matchTeam(t, teams) : null) ?? clean(t)));

  /** Canonical in-field team for typed text, or null if it is out. */
  const canonTeam = (raw: string | null | undefined): string | null => (teams ? matchTeam(raw, teams) : clean(raw) ? tidy(raw!) : null);
  /** Can this team still reach the Final Four (or win it all)? */
  const teamAlive = (canon: string | null): boolean => {
    if (!canon) return false;
    if (fourDecided >= CRISTO_BALL_PLAYOFF_TEAM_COUNT) return actualFourCanon.has(canon);
    const idx = branchOf(canon);
    if (idx >= 0 && settledBranch.has(idx)) return settledBranch.get(idx) === canon;
    return true;
  };

  // ---- Build question items ----
  const sections: CristoBallProgressSection[] = [];
  const addSection = (key: CristoBallProgressSection["key"], title: string, items: CristoBallProgressItem[]) => sections.push({ key, title, items });
  const graded = entries.map((e) => ({ entry: e, result: gradeCristoBallEntry(e, results) }));

  const base = (
    id: string,
    section: CristoBallProgressItem["section"],
    label: string,
    points: number,
  ): CristoBallProgressItem => ({
    id,
    section,
    label,
    points,
    status: "pending",
    actual: null,
    note: notes[id] ?? null,
    slots: 1,
    decidedSlots: 0,
    correctCount: null,
    answeredCount: 0,
    pickCounts: null,
  });

  // Conference champions
  addSection(
    "conference",
    "Conference champions",
    CRISTO_BALL_CATEGORIES.map((cat) => {
      const item = base(cat.key, "conference", cat.label.replace(/^2026 /, ""), cat.points);
      const actual = results.actualPicks?.[cat.key];
      const answers = entries.map((e) => e.picks?.[cat.key]).filter((v): v is string => !!v);
      item.answeredCount = answers.length;
      if (actual) {
        item.status = "decided";
        item.actual = actual;
        item.decidedSlots = 1;
        item.correctCount = graded.filter((g) => g.result.breakdown.conferencePoints[cat.key] > 0).length;
      } else {
        item.pickCounts = countPicks(answers, [...cat.options], () => true, "Other");
      }
      return item;
    }),
  );

  // Season yes/no questions
  addSection(
    "season",
    "This season",
    CRISTO_BALL_SEASON_QUESTIONS.map((q) => {
      const item = base(q.key, "season", q.label, q.points);
      const actual = results.actualSeasonAnswers?.[q.key];
      const answers = entries.map((e) => e.seasonAnswers?.[q.key]).filter((v): v is boolean => v === true || v === false);
      item.answeredCount = answers.length;
      if (actual === true || actual === false) {
        item.status = "decided";
        item.actual = actual ? "Yes" : "No";
        item.decidedSlots = 1;
        item.correctCount = graded.filter((g) => g.result.breakdown.seasonAnswerPoints[q.key] > 0).length;
      } else {
        const known = contenders.knownSeasonAnswers?.[q.key];
        item.pickCounts = [
          { label: "Yes", count: answers.filter((a) => a).length, alive: known === undefined || known === true },
          { label: "No", count: answers.filter((a) => !a).length, alive: known === undefined || known === false },
        ];
      }
      return item;
    }),
  );

  // First arrest (choice question)
  addSection(
    "choice",
    "Other questions",
    CRISTO_BALL_CHOICE_QUESTIONS.map((q) => {
      const item = base(q.key, "choice", q.label, q.points);
      const actual = results.actualChoicePicks?.[q.key];
      const answers = entries.map((e) => e.choicePicks?.[q.key]).filter((v): v is string => !!v);
      item.answeredCount = answers.length;
      if (actual) {
        item.status = "decided";
        item.actual = actual;
        item.decidedSlots = 1;
        item.correctCount = graded.filter((g) => g.result.breakdown.choicePoints[q.key] > 0).length;
      } else {
        item.pickCounts = countPicks(answers, [...q.options], () => true, "Other");
      }
      return item;
    }),
  );

  // Win totals
  addSection(
    "winTotals",
    "Win totals",
    CRISTO_BALL_WIN_TOTALS.map((w) => {
      const item = base(w.key, "winTotals", `${w.team} over/under ${w.line}`, w.points);
      const wins = results.actualWinTotals?.[w.key];
      const answers = entries.map((e) => e.winTotalPicks?.[w.key]).filter((v): v is "over" | "under" => v === "over" || v === "under");
      item.answeredCount = answers.length;
      if (wins !== null && wins !== undefined) {
        const side = wins > w.line ? "over" : "under";
        item.status = "decided";
        item.actual = `${wins} ${wins === 1 ? "win" : "wins"} (${side === "over" ? "Over" : "Under"})`;
        item.decidedSlots = 1;
        item.correctCount = graded.filter((g) => g.result.breakdown.winTotalPoints[w.key] > 0).length;
      } else {
        item.pickCounts = [
          { label: "Over", count: answers.filter((a) => a === "over").length, alive: true },
          { label: "Under", count: answers.filter((a) => a === "under").length, alive: true },
        ];
      }
      return item;
    }),
  );

  // Final Four
  const four = base("finalFour", "finalFour", "Final Four", CRISTO_BALL_PLAYOFF_TEAM_POINTS);
  four.slots = CRISTO_BALL_PLAYOFF_TEAM_COUNT;
  four.decidedSlots = Math.min(fourDecided, CRISTO_BALL_PLAYOFF_TEAM_COUNT);
  four.status = fourDecided >= CRISTO_BALL_PLAYOFF_TEAM_COUNT ? "decided" : fourDecided > 0 ? "partial" : "pending";
  four.actual = fourDecided > 0 ? actualFour.join(", ") : null;
  const fourPicks = entries.flatMap((e) => (e.playoffPicks ?? []).map(tidy).filter(Boolean));
  four.answeredCount = entries.filter((e) => (e.playoffPicks ?? []).some((p) => p.trim())).length;
  if (four.status !== "decided") {
    four.pickCounts = teams
      ? countPicks(
          fourPicks.map((p) => matchTeam(p, teams)).filter((t): t is string => !!t),
          teams.filter((t) => teamAlive(t)),
          () => true,
          "Not in the playoff",
        ).map((c) => c)
      : null;
    if (four.pickCounts && teams) {
      const outCount = fourPicks.filter((p) => !matchTeam(p, teams)).length;
      if (outCount > 0 && !four.pickCounts.some((c) => c.label === "Not in the playoff")) four.pickCounts.push({ label: "Not in the playoff", count: outCount, alive: false });
    }
  }
  addSection("finalFour", "Final Four", [four]);

  // Champion
  const champ = base("champion", "champion", "National champion", CRISTO_BALL_NATIONAL_CHAMP_POINTS);
  const champPicks = entries.map((e) => tidy(e.nationalChampPick ?? "")).filter(Boolean);
  champ.answeredCount = champPicks.length;
  if (champDecided) {
    champ.status = "decided";
    champ.actual = results.actualNationalChamp!.trim();
    champ.decidedSlots = 1;
    champ.correctCount = graded.filter((g) => g.result.breakdown.nationalChampPoints > 0).length;
  } else if (teams) {
    const counts = new Map<string, number>();
    let out = 0;
    for (const p of champPicks) {
      const t = matchTeam(p, teams);
      if (t) counts.set(t, (counts.get(t) ?? 0) + 1);
      else out += 1;
    }
    champ.pickCounts = Array.from(counts.entries())
      .map(([label, count]) => ({ label, count, alive: teamAlive(label) }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    if (out > 0) champ.pickCounts.push({ label: "Not in the playoff", count: out, alive: false });
  }
  addSection("champion", "National champion", [champ]);

  // Heisman
  const heis = base("heisman", "heisman", "Heisman Trophy winner", CRISTO_BALL_HEISMAN_POINTS);
  const heisPicks = entries.map((e) => tidy(e.heismanPick ?? "")).filter(Boolean);
  heis.answeredCount = heisPicks.length;
  if (heismanDecided) {
    heis.status = "decided";
    heis.actual = results.actualHeisman!.trim();
    heis.decidedSlots = 1;
    heis.correctCount = graded.filter((g) => g.result.breakdown.heismanPoints > 0).length;
  } else if (finalists) {
    const counts = new Map<string, number>(finalists.map((f) => [f, 0]));
    let out = 0;
    for (const p of heisPicks) {
      const f = matchFinalist(p, finalists);
      if (f) counts.set(f, counts.get(f)! + 1);
      else out += 1;
    }
    heis.pickCounts = Array.from(counts.entries()).map(([label, count]) => ({ label, count, alive: true })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
    if (out > 0) heis.pickCounts.push({ label: "Not a finalist", count: out, alive: false });
  } else {
    const counts = new Map<string, number>();
    for (const p of heisPicks) counts.set(p, (counts.get(p) ?? 0) + 1);
    heis.pickCounts = Array.from(counts.entries()).map(([label, count]) => ({ label, count, alive: true })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
  }
  addSection("heisman", "Heisman Trophy", [heis]);

  // ---- Summary ----
  const allItems = sections.flatMap((s) => s.items);
  const total = allItems.reduce((n, i) => n + i.slots, 0);
  const decided = allItems.reduce((n, i) => n + i.decidedSlots, 0);
  const totalPoints = allItems.reduce((n, i) => n + i.points * i.slots, 0);
  const decidedPoints = allItems.reduce((n, i) => n + i.points * i.decidedSlots, 0);

  // ---- Players ----
  const players: Omit<CristoBallProgressPlayer, "rank" | "aliveForFirst">[] = graded.map(({ entry, result }) => {
    const openPicks: CristoBallOpenPick[] = [];
    let remaining = 0;
    const add = (section: CristoBallOpenPick["section"], label: string, pick: string, alive: boolean, points: number) => {
      openPicks.push({ section, label, pick, alive, points });
      if (alive) remaining += points;
    };

    for (const cat of CRISTO_BALL_CATEGORIES) {
      if (results.actualPicks?.[cat.key]) continue;
      const pick = entry.picks?.[cat.key];
      if (pick) add("conference", cat.label.replace(/^2026 /, ""), pick, true, cat.points);
    }
    for (const q of CRISTO_BALL_SEASON_QUESTIONS) {
      const actual = results.actualSeasonAnswers?.[q.key];
      if (actual === true || actual === false) continue;
      const answer = entry.seasonAnswers?.[q.key];
      if (answer !== true && answer !== false) continue;
      const known = contenders.knownSeasonAnswers?.[q.key];
      add("season", SHORT_LABELS[q.key] ?? q.label, answer ? "Yes" : "No", known === undefined || known === answer, q.points);
    }
    for (const q of CRISTO_BALL_CHOICE_QUESTIONS) {
      if (results.actualChoicePicks?.[q.key]) continue;
      const pick = entry.choicePicks?.[q.key];
      if (pick) add("choice", q.label, pick, true, q.points);
    }
    for (const w of CRISTO_BALL_WIN_TOTALS) {
      const wins = results.actualWinTotals?.[w.key];
      if (wins !== null && wins !== undefined) continue;
      const pick = entry.winTotalPicks?.[w.key];
      if (pick) add("winTotals", `${w.team} ${w.line}`, pick === "over" ? "Over" : "Under", true, w.points);
    }

    // Final Four picks that haven't been matched yet, plus the champion pick.
    const alreadyHit = new Set(actualFourCanon);
    const picks = (entry.playoffPicks ?? []).map(tidy).filter(Boolean);
    const open = picks.filter((p) => !alreadyHit.has((teams ? matchTeam(p, teams) : null) ?? clean(p)));
    const live = open.map((p) => ({ raw: p, canon: canonTeam(p), alive: teamAlive(canonTeam(p)) }));
    let fourMax = 0;
    let champBonus = 0;
    const champCanon = canonTeam(entry.nationalChampPick);
    const champAlive = !champDecided && !!entry.nationalChampPick?.trim() && teamAlive(champCanon);
    if (slotsLeft > 0) {
      const aliveTeams = live.filter((l) => l.alive && l.canon).map((l) => l.canon!);
      if (branches.length > 0) {
        // One Final Four team per undecided branch: the best a player can do in a branch is their most-repeated alive pick.
        const bestByBranch = new Map<number, Map<string, number>>();
        for (const t of aliveTeams) {
          const idx = branchOf(t);
          if (idx < 0) continue;
          const m = bestByBranch.get(idx) ?? new Map<string, number>();
          m.set(t, (m.get(t) ?? 0) + 1);
          bestByBranch.set(idx, m);
        }
        // Each branch sends exactly one team to the Final Four, so a player's
        // best in a branch is however many times they picked one single team.
        const bestOf = (idx: number, onlyTeam?: string) => {
          const m = bestByBranch.get(idx);
          if (!m) return 0;
          if (onlyTeam !== undefined) return m.get(onlyTeam) ?? 0;
          return Math.max(0, ...Array.from(m.values()));
        };
        let withoutChamp = 0;
        for (const idx of Array.from(bestByBranch.keys())) withoutChamp += bestOf(idx);
        fourMax = withoutChamp;
        if (champAlive && champCanon) {
          const cIdx = branchOf(champCanon);
          // With the champion pick winning, its branch is settled too, so only
          // Final Four picks of that same team count in that branch.
          const withChamp = cIdx >= 0 ? withoutChamp - bestOf(cIdx) + bestOf(cIdx, champCanon) : withoutChamp;
          const ptsWithout = withoutChamp * CRISTO_BALL_PLAYOFF_TEAM_POINTS;
          const ptsWith = withChamp * CRISTO_BALL_PLAYOFF_TEAM_POINTS + CRISTO_BALL_NATIONAL_CHAMP_POINTS;
          fourMax = ptsWith >= ptsWithout ? withChamp : withoutChamp;
          if (ptsWith >= ptsWithout) champBonus = CRISTO_BALL_NATIONAL_CHAMP_POINTS;
        }
      } else {
        fourMax = Math.min(aliveTeams.length, slotsLeft);
        if (champAlive) champBonus = CRISTO_BALL_NATIONAL_CHAMP_POINTS;
      }
    } else if (champAlive) {
      champBonus = CRISTO_BALL_NATIONAL_CHAMP_POINTS;
    }
    for (const l of live) openPicks.push({ section: "finalFour", label: "Final Four", pick: l.raw, alive: l.alive, points: CRISTO_BALL_PLAYOFF_TEAM_POINTS });
    remaining += fourMax * CRISTO_BALL_PLAYOFF_TEAM_POINTS;

    if (!champDecided && entry.nationalChampPick?.trim()) {
      openPicks.push({ section: "champion", label: "National champion", pick: tidy(entry.nationalChampPick), alive: champAlive, points: CRISTO_BALL_NATIONAL_CHAMP_POINTS });
      remaining += champBonus;
    }

    if (!heismanDecided && entry.heismanPick?.trim()) {
      const alive = finalists ? !!matchFinalist(entry.heismanPick, finalists) : true;
      openPicks.push({ section: "heisman", label: "Heisman winner", pick: tidy(entry.heismanPick), alive, points: CRISTO_BALL_HEISMAN_POINTS });
      if (alive) remaining += CRISTO_BALL_HEISMAN_POINTS;
    }

    return {
      userId: entry.userId,
      name: names.get(entry.userId) ?? "Unknown",
      points: result.total,
      maxPoints: result.total + remaining,
      openPicks,
    };
  });

  const topPoints = Math.max(0, ...players.map((p) => p.points));
  const ranked: CristoBallProgressPlayer[] = players
    .map((p) => ({
      ...p,
      rank: 1 + players.filter((o) => o.points > p.points).length,
      // Alive if their ceiling still reaches the best score anyone has today.
      aliveForFirst: p.maxPoints >= topPoints,
    }))
    .sort((a, b) => a.rank - b.rank || b.maxPoints - a.maxPoints || a.name.localeCompare(b.name));

  return {
    seasonYear,
    summary: {
      decided,
      total,
      decidedPoints,
      totalPoints,
      remainingPoints: totalPoints - decidedPoints,
      playerCount: ranked.length,
      noEntryCount: users.filter((u) => !entries.some((e) => e.userId === u.id)).length,
      aliveForFirstCount: ranked.filter((p) => p.aliveForFirst).length,
    },
    sections,
    players: ranked,
  };
}

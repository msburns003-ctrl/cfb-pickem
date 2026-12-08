import { describe, expect, it } from "vitest";
import { buildCristoBallProgress, matchFinalist, matchTeam } from "../server/cristoball-progress";
import { CRISTO_BALL_CONTENDERS } from "../server/cristoball-config";
import type { CristoBallEntry, CristoBallResults } from "@shared/schema";

const results = (f: Partial<CristoBallResults> = {}): CristoBallResults => ({
  id: 3, seasonYear: 2026, actualPicks: { sec: "Georgia" }, actualSeasonAnswers: {}, actualChoicePicks: {},
  actualWinTotals: {}, actualNationalChamp: null, actualPlayoffTeams: [], actualHeisman: null, gradedAt: null, lockDeadline: null, ...f,
});
const entry = (userId: number, f: Partial<CristoBallEntry>): CristoBallEntry => ({
  id: userId, userId, seasonYear: 2026, picks: {}, seasonAnswers: {}, choicePicks: {}, winTotalPicks: {},
  nationalChampPick: null, playoffPicks: [], heismanPick: null, pointsEarned: null, pointsBreakdown: null,
  submittedAt: "", updatedAt: "", ...f,
});
const users = [{ id: 1, name: "A" }, { id: 2, name: "B" }, { id: 3, name: "C" }];
const c2026 = CRISTO_BALL_CONTENDERS[2026];

describe("lenient matching", () => {
  it("matches abbreviations and suffixes to playoff teams", () => {
    expect(matchTeam("Ohio St", c2026.teams!)).toBeNull(); // Ohio State missed the 2026 field
    expect(matchTeam("Notre dame ", c2026.teams!)).toBe("Notre Dame");
    expect(matchTeam("ND", c2026.teams!)).toBe("Notre Dame");
    expect(matchTeam("Oregon Ducks", c2026.teams!)).toBeNull();
  });
  it("matches Heisman picks by last name, tolerating one typo", () => {
    expect(matchFinalist("Mensah", c2026.heismanFinalists!)).toBe("Darian Mensah");
    expect(matchFinalist("Darien Mensah ", c2026.heismanFinalists!)).toBe("Darian Mensah");
    expect(matchFinalist("CJ Carr", c2026.heismanFinalists!)).toBeNull();
  });
});

describe("buildCristoBallProgress", () => {
  it("counts decided questions and points", () => {
    const out = buildCristoBallProgress({ seasonYear: 2026, results: results(), entries: [], users, contenders: c2026 });
    expect(out.summary.decided).toBe(1);
    expect(out.summary.total).toBe(41);
    expect(out.summary.decidedPoints).toBe(3);
    expect(out.summary.totalPoints).toBe(69);
  });

  it("caps the max at points now plus open questions still alive, one Final Four team per branch", () => {
    const e = entry(1, {
      picks: { sec: "Georgia" },
      playoffPicks: ["Georgia", "Indiana", "Oregon", "Texas"],
      nationalChampPick: "Georgia",
      heismanPick: "Arch Manning",
      seasonAnswers: { archManningHeisman: true, pac12Top25: true },
    });
    const out = buildCristoBallProgress({ seasonYear: 2026, results: results(), entries: [e], users, contenders: c2026 });
    const p = out.players[0];
    expect(p.points).toBe(3);
    // Final Four: Georgia/Indiana are the same branch (1 slot), Texas another (1), Oregon out => 4.
    // Champion Georgia alive => 5. Heisman not a finalist => 0. Arch question known No => 0. Pac-12 open => 1.
    expect(p.maxPoints).toBe(3 + 4 + 5 + 1);
  });

  it("marks players out of first when their ceiling is below the leader", () => {
    const leader = entry(1, { picks: { sec: "Georgia" }, playoffPicks: ["Georgia", "Texas", "Notre Dame", "Miami"], nationalChampPick: "Georgia", heismanPick: "Mensah" });
    const trailer = entry(2, { playoffPicks: ["Oregon", "Ohio State", "LSU", "Oklahoma"] });
    const out = buildCristoBallProgress({ seasonYear: 2026, results: results(), entries: [leader, trailer], users, contenders: c2026 });
    expect(out.players.find((p) => p.userId === 1)!.aliveForFirst).toBe(true);
    expect(out.players.find((p) => p.userId === 2)!.aliveForFirst).toBe(false);
  });
});

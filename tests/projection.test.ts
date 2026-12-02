import { describe, expect, it } from "vitest";
import { tallyWeek } from "@/lib/projection";
import type { Game } from "@shared/schema";

const G = (id: number, fields: Partial<Game>): Game =>
  ({ id, weekId: 1, awayTeam: `A${id}`, homeTeam: `H${id}`, favoriteTeam: `H${id}`, spread: 3, pickType: "SU", isSelected: true, status: "scheduled", awayScore: null, homeScore: null, isMoneyGame: false, kickoff: "", ...fields }) as Game;

describe("tallyWeek", () => {
  const games = [G(1, { isMoneyGame: true }), G(2, {}), G(3, {}), G(4, {})];
  const live = {
    1: { state: "in" as const, awayScore: 7, homeScore: 14, detail: "Q2" }, // H1 winning, money game
    2: { state: "in" as const, awayScore: 21, homeScore: 7, detail: "Q3" }, // A2 winning
    3: { state: "in" as const, awayScore: 10, homeScore: 10, detail: "Q1" }, // tied
  };
  const picks = {
    1: { selectedTeam: "H1", isCorrect: null },
    2: { selectedTeam: "H2", isCorrect: null },
    3: { selectedTeam: "A3", isCorrect: null },
    4: { selectedTeam: "A4", isCorrect: true }, // already graded
  };

  it("projects points under the league's rules", () => {
    const t = tallyWeek(games, picks, 1, null, live);
    expect(t).toMatchObject({ wins: 1, losses: 0, liveWinning: 1, liveLosing: 1, liveEven: 1, officialPoints: 1 });
    expect(t.projectedPoints).toBe(3); // 1 official + 2 for the winning money game
  });

  it("adds upset points only while the underdog leads outright", () => {
    const upsetGame = G(9, { awayTeam: "Navy", homeTeam: "Army", favoriteTeam: "Army", spread: 9, isSelected: false });
    const upset = { result: "pending" as const, spread: 9, underdogTeam: "Navy", game: upsetGame };
    const leading = tallyWeek([], {}, 0, upset, { 9: { state: "in", awayScore: 14, homeScore: 10, detail: "" } });
    expect(leading).toMatchObject({ upsetLive: "winning", projectedPoints: 2 });
    const trailing = tallyWeek([], {}, 0, upset, { 9: { state: "in", awayScore: 7, homeScore: 10, detail: "" } });
    expect(trailing).toMatchObject({ upsetLive: "losing", projectedPoints: 0 });
  });

  it("projects a lock at double when winning and minus the base when losing", () => {
    const g = [G(1, { pointValue: 3 }), G(2, { pointValue: 3 }), G(3, { isMoneyGame: true })];
    const scores = {
      1: { state: "in" as const, awayScore: 7, homeScore: 14, detail: "" }, // H1 winning
      2: { state: "in" as const, awayScore: 21, homeScore: 7, detail: "" }, // H2 losing
      3: { state: "in" as const, awayScore: 21, homeScore: 7, detail: "" }, // H3 losing, not a lock
    };
    const winLock = tallyWeek(g, { 1: { selectedTeam: "H1", isCorrect: null, isLock: true } }, 0, null, scores, true);
    expect(winLock.projectedPoints).toBe(6);
    const loseLock = tallyWeek(g, { 2: { selectedTeam: "H2", isCorrect: null, isLock: true }, 3: { selectedTeam: "H3", isCorrect: null } }, 1, null, scores, true);
    expect(loseLock.projectedPoints).toBe(-2); // 1 official - 3 for the losing lock, 0 for a losing normal pick
    // Ignored when the week has no lock feature.
    expect(tallyWeek(g, { 1: { selectedTeam: "H1", isCorrect: null, isLock: true } }, 0, null, scores, false).projectedPoints).toBe(3);
  });
});

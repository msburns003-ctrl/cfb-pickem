import { beforeEach, describe, expect, it, vi } from "vitest";
import { fake, game, pick, resetDb, user, week } from "./fake-storage";

vi.mock("../server/storage", () => ({ storage: fake }));
const { computeStandings } = await import("../server/scoring");

// Production reaches Supabase through the pplx.app credential relay, where a
// round trip is ~150-300ms. Walking 14 weeks one query at a time took 20s+ per
// standings computation, so the Standings and Grid pages timed out on game day.
const LATENCY_MS = 40;

describe("standings with a slow database", () => {
  beforeEach(() => {
    resetDb();
    user({ id: 1, name: "A" });
    for (let w = 1; w <= 14; w++) {
      week({ id: w, status: "graded" });
      game({ id: w, weekId: w, awayTeam: "X", homeTeam: "Y", favoriteTeam: "Y", spread: 3, isSelected: true, status: "final" });
      pick({ id: w, gameId: w, userId: 1, selectedTeam: "X", isCorrect: true, pointsEarned: 1 });
    }
  });

  it("loads weeks in parallel instead of one query at a time", async () => {
    const methods = ["listPicksByWeek", "listUpsetPicksByWeek", "listPropPicksByWeek"] as const;
    const originals = methods.map((m) => fake[m].bind(fake));
    methods.forEach((m, i) => {
      (fake as any)[m] = async (...args: unknown[]) => {
        await new Promise((r) => setTimeout(r, LATENCY_MS));
        return (originals[i] as any)(...args);
      };
    });
    try {
      const start = Date.now();
      const rows = await computeStandings();
      const elapsed = Date.now() - start;
      expect(rows[0].totalPoints).toBe(14);
      // Sequential: 14 weeks x 3 calls x 40ms = 1680ms. Parallel: ~3 rounds.
      expect(elapsed).toBeLessThan(600);
    } finally {
      methods.forEach((m, i) => ((fake as any)[m] = originals[i]));
    }
  });
});

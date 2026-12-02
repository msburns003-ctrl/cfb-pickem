import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, fake, game, pick, resetDb, user, week } from "./fake-storage";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");
const { assignMoneyGames, gradeCompletedGames, pickTypeAfterSpreadChange } = await import("../server/scoring");

const p = (id: number) => db.picks.find((x) => x.id === id)!;
beforeEach(() => {
  resetDb();
  resetAllLimits();
});

// Georgia -7.5 at Florida, final 24-20: Georgia wins, the underdog covers.
const covered = { awayTeam: "Georgia", homeTeam: "Florida", favoriteTeam: "Georgia", spread: 7.5, status: "final" as const, awayScore: 24, homeScore: 20 };

describe("grading with per-game point values", () => {
  it.each([3, 2])("a %i-point game: correct earns that many, wrong earns 0", async (value) => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...covered, pointValue: value });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida" });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Georgia" });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(value);
    expect(p(2).pointsEarned).toBe(0);
  });

  it("a push earns 0 whatever the value", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, awayTeam: "Texas", homeTeam: "Oklahoma", favoriteTeam: "Texas", spread: 7, status: "final", awayScore: 27, homeScore: 20, pointValue: 3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Texas" });
    await gradeCompletedGames(1);
    expect(p(1)).toMatchObject({ isCorrect: false, pointsEarned: 0 });
  });

  it("null point value keeps the legacy 2 (money game) / 1", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...covered, isMoneyGame: true });
    game({ id: 11, weekId: 1, awayTeam: "Ohio State", homeTeam: "Penn State", favoriteTeam: "Ohio State", spread: 3, status: "final", awayScore: 14, homeScore: 17 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida" });
    pick({ id: 2, gameId: 11, userId: 1, selectedTeam: "Penn State" });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(2);
    expect(p(2).pointsEarned).toBe(1);
  });

  it("an explicit value beats the money-game flag", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...covered, isMoneyGame: true, pointValue: 3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida" });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(3);
  });

  it("a small-spread game forced to ATS grades by the covering team, not the winner", async () => {
    week({ id: 1 });
    // Georgia -3 wins 24-23: wins straight up but does not cover.
    game({ id: 10, weekId: 1, awayTeam: "Georgia", homeTeam: "Florida", favoriteTeam: "Georgia", spread: 3, pickType: "ATS", status: "final", awayScore: 24, homeScore: 23, pointValue: 2 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Georgia" });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Florida" });
    await gradeCompletedGames(1);
    expect(p(1)).toMatchObject({ isCorrect: false, pointsEarned: 0 });
    expect(p(2)).toMatchObject({ isCorrect: true, pointsEarned: 2 });
  });
});

describe("lock with stored point values", () => {
  it.each([
    [3, 6, -3],
    [2, 4, -2],
  ])("%i-point game: lock win %i, lock loss %i", async (value, win, loss) => {
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, ...covered, pointValue: value });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida", isLock: true });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Georgia", isLock: true });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(win);
    expect(p(2).pointsEarned).toBe(loss);
  });
});

describe("assignMoneyGames", () => {
  it("never flags games with an explicit point value, and clears stale flags", async () => {
    week({ id: 1, moneyGameCount: 2, moneyGamesAssigned: false });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, pointValue: 3, isMoneyGame: true });
    game({ id: 11, weekId: 1, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3 });
    game({ id: 12, weekId: 1, awayTeam: "E", homeTeam: "F", favoriteTeam: "E", spread: 3 });
    game({ id: 13, weekId: 1, awayTeam: "G", homeTeam: "H", favoriteTeam: "G", spread: 3, pointValue: 2 });
    await assignMoneyGames(1);
    expect(db.games.filter((g) => g.isMoneyGame).map((g) => g.id).sort()).toEqual([11, 12]);
  });
});

describe("pickTypeAfterSpreadChange", () => {
  it("keeps ATS only for an ATS game that has a point value", () => {
    expect(pickTypeAfterSpreadChange({ pickType: "ATS", pointValue: 3 }, 2)).toBe("ATS");
    expect(pickTypeAfterSpreadChange({ pickType: "ATS", pointValue: null }, 2)).toBe("SU");
    expect(pickTypeAfterSpreadChange({ pickType: "SU", pointValue: 3 }, 2)).toBe("SU");
    expect(pickTypeAfterSpreadChange({ pickType: "SU", pointValue: 3 }, 9)).toBe("ATS");
    expect(pickTypeAfterSpreadChange({ pickType: "ATS", pointValue: 3 }, 9)).toBe("ATS");
  });
});

describe("PATCH /api/admin/games/:id", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    server = createServer(app);
    await registerRoutes(server, app);
    await new Promise<void>((r) => server.listen(0, r));
    base = `http://localhost:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => server.close());

  async function loginAs(id: number) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `u${id}@example.com`, password: "secret1" }),
    });
    return (res.headers.get("set-cookie") ?? "").split(";")[0];
  }
  const patch = (cookie: string, id: number, body: unknown) =>
    fetch(`${base}/api/admin/games/${id}`, { method: "PATCH", headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
  const g = (id: number) => db.games.find((x) => x.id === id)!;

  async function seed() {
    user({ id: 1, name: "M", email: "u1@example.com", passwordHash: hashPassword("secret1") });
    user({ id: 2, name: "Admin", email: "u2@example.com", passwordHash: hashPassword("secret1"), isAdmin: true });
    week({ id: 1 });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3 }); // SU, no value
    game({ id: 11, weekId: 1, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3, pickType: "ATS", pointValue: 3 });
    return loginAs(2);
  }

  it("requires an admin", async () => {
    await seed();
    expect((await patch(await loginAs(1), 10, { pointValue: 3 })).status).toBe(403);
    expect(g(10).pointValue).toBeNull();
  });

  it("validates pointValue (int 1-10 or null)", async () => {
    const admin = await seed();
    for (const bad of [0, 11, 2.5, -1, "3", true]) expect((await patch(admin, 10, { pointValue: bad })).status).toBe(400);
    expect(g(10).pointValue).toBeNull();
    expect((await patch(admin, 10, { pointValue: 10 })).status).toBe(200);
    expect(g(10).pointValue).toBe(10);
    expect((await patch(admin, 10, { pointValue: null })).status).toBe(200);
    expect(g(10).pointValue).toBeNull();
    expect((await patch(admin, 10, { pickType: "BOTH" })).status).toBe(400);
  });

  it("respects an explicit pickType, even with a spread in the same request", async () => {
    const admin = await seed();
    await patch(admin, 10, { pickType: "ATS" });
    expect(g(10).pickType).toBe("ATS");
    await patch(admin, 10, { pickType: "SU", spread: 14 });
    expect(g(10)).toMatchObject({ pickType: "SU", spread: 14 });
    await patch(admin, 10, { pickType: "ATS", spread: 1 });
    expect(g(10)).toMatchObject({ pickType: "ATS", spread: 1 });
  });

  it("spread-only edits recompute the type, except ATS is kept when a point value is set", async () => {
    const admin = await seed();
    await patch(admin, 10, { spread: 9 });
    expect(g(10).pickType).toBe("ATS"); // recomputed
    await patch(admin, 10, { spread: 2 });
    expect(g(10).pickType).toBe("SU"); // recomputed back

    await patch(admin, 11, { spread: 1.5 });
    expect(g(11).pickType).toBe("ATS"); // kept: ATS with a point value
    await patch(admin, 11, { pointValue: null, spread: 2 });
    expect(g(11).pickType).toBe("SU"); // value cleared in the same request: normal rule
  });

  it("404s for an unknown game on a spread edit", async () => {
    const admin = await seed();
    expect((await patch(admin, 999, { spread: 3 })).status).toBe(404);
  });
});

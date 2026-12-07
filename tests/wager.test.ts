import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, fake, game, pick, resetDb, user, week } from "./fake-storage";
import { isValidWager, scorePick, wagerOf, wagerPoints } from "@shared/outcome";
import { tallyWeek } from "@/lib/projection";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");
const { invalidate, prefixes } = await import("../server/cache");
const { assignMoneyGames, computeSeasonStats, computeStandings, gradeCompletedGames, pickTypeAfterSpreadChange } = await import("../server/scoring");

const H = 3600e3;
const iso = (ms: number) => new Date(ms).toISOString();
const p = (id: number) => db.picks.find((x) => x.id === id)!;

beforeEach(() => {
  resetDb();
  resetAllLimits();
  invalidate(prefixes.dashboard);
  invalidate(prefixes.grid);
  invalidate(prefixes.standings);
});

// Navy at Army, Army -1.5, ATS. Army wins by 1 (does NOT cover); Navy +1.5 covers.
const armyWinsBy1 = { awayTeam: "Navy", homeTeam: "Army", favoriteTeam: "Army", spread: 1.5, pickType: "ATS" as const, isWagerGame: true, status: "final" as const, awayScore: 20, homeScore: 21 };
// Army wins by 3: Army covers.
const armyWinsBy3 = { ...armyWinsBy1, awayScore: 17, homeScore: 20 };

describe("wager helpers", () => {
  it("accepts only whole numbers 1-5", () => {
    for (const ok of [1, 2, 3, 4, 5]) expect(isValidWager(ok)).toBe(true);
    for (const bad of [0, 6, -1, 2.5, "3", null, undefined, NaN, true]) expect(isValidWager(bad)).toBe(false);
  });
  it("a missing wager counts as 1", () => {
    expect(wagerOf({ wager: null })).toBe(1);
    expect(wagerOf({})).toBe(1);
    expect(wagerOf(undefined)).toBe(1);
    expect(wagerOf({ wager: 4 })).toBe(4);
  });
  it("+wager right, -wager wrong, 0 on a push", () => {
    expect(wagerPoints(5, "win")).toBe(5);
    expect(wagerPoints(5, "loss")).toBe(-5);
    expect(wagerPoints(5, "push")).toBe(0);
  });
  it("scorePick ignores point value, money game and lock on a wager game", () => {
    const g = { isMoneyGame: true, pointValue: 3, isWagerGame: true };
    expect(scorePick(g, { wager: 2, isLock: true }, "win", true)).toBe(2);
    expect(scorePick(g, { wager: 2, isLock: true }, "loss", true)).toBe(-2);
    // ...and leaves normal games exactly as they were.
    expect(scorePick({ isMoneyGame: true }, { isLock: false }, "win", false)).toBe(2);
    expect(scorePick({ isMoneyGame: false, pointValue: 3 }, { isLock: true }, "loss", true)).toBe(-3);
    expect(scorePick({ isMoneyGame: false }, { wager: 5 }, "loss", false)).toBe(0);
  });
});

describe("grading a wager game", () => {
  it("scores +wager for the cover and -wager against, by the spread (not the winner)", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...armyWinsBy1 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Navy", wager: 5 }); // covered
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Army", wager: 3 }); // won but did not cover
    pick({ id: 3, gameId: 10, userId: 3, selectedTeam: "Army" }); // no wager saved: counts as 1
    pick({ id: 4, gameId: 10, userId: 4, selectedTeam: "Navy" }); // no wager saved: counts as 1
    await gradeCompletedGames(1);
    expect(p(1)).toMatchObject({ isCorrect: true, pointsEarned: 5 });
    expect(p(2)).toMatchObject({ isCorrect: false, pointsEarned: -3 });
    expect(p(3)).toMatchObject({ isCorrect: false, pointsEarned: -1 });
    expect(p(4)).toMatchObject({ isCorrect: true, pointsEarned: 1 });
  });

  it("Army covering pays the Army pickers", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...armyWinsBy3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army", wager: 4 });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Navy", wager: 2 });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(4);
    expect(p(2).pointsEarned).toBe(-2);
  });

  it("a push scores 0 whatever the wager", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...armyWinsBy1, spread: 1, awayScore: 20, homeScore: 21 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army", wager: 5 });
    await gradeCompletedGames(1);
    expect(p(1)).toMatchObject({ isCorrect: false, pointsEarned: 0 });
  });

  it("ignores a lock flag on a wager game, even in a lock week", async () => {
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, ...armyWinsBy3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army", wager: 2, isLock: true });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(2);
  });

  it("never makes a wager game a money game", async () => {
    week({ id: 1, moneyGameCount: 2, moneyGamesAssigned: false });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, isWagerGame: true });
    game({ id: 11, weekId: 1, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3 });
    await assignMoneyGames(1);
    expect(db.games.filter((g) => g.isMoneyGame).map((g) => g.id)).toEqual([11]);
  });

  it("flows into standings and stats as negative and positive points", async () => {
    user({ id: 1, name: "A" });
    user({ id: 2, name: "B" });
    user({ id: 3, name: "C" });
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...armyWinsBy1 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Navy", wager: 5 });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Army", wager: 3 });
    // user 3 made no pick: 0
    await gradeCompletedGames(1);
    const rows = await computeStandings();
    expect(rows.find((r) => r.userId === 1)).toMatchObject({ totalPoints: 5, rank: 1 });
    expect(rows.find((r) => r.userId === 3)).toMatchObject({ totalPoints: 0, rank: 2 });
    expect(rows.find((r) => r.userId === 2)).toMatchObject({ totalPoints: -3, rank: 3 });
    const stats = await computeSeasonStats();
    expect(stats.members.find((m) => m.userId === 2)).toMatchObject({ totalPoints: -3, ats: { wins: 0, losses: 1, pushes: 0 } });
    expect(stats.members.find((m) => m.userId === 1)!.weeks[0].points).toBe(5);
  });
});

describe("a wager game is always against the spread", () => {
  it("keeps ATS however small the line", () => {
    expect(pickTypeAfterSpreadChange({ pickType: "ATS", pointValue: null, isWagerGame: true }, 1.5)).toBe("ATS");
    expect(pickTypeAfterSpreadChange({ pickType: "SU", pointValue: null, isWagerGame: true }, 1.5)).toBe("ATS");
    expect(pickTypeAfterSpreadChange({ pickType: "ATS", pointValue: null, isWagerGame: false }, 1.5)).toBe("SU");
  });
});

describe("live projection", () => {
  it("projects +wager when covering and -wager when not", () => {
    const g = { id: 10, ...armyWinsBy1, status: "scheduled", isMoneyGame: false, pointValue: null } as never;
    const live = { 10: { state: "in", awayScore: 20, homeScore: 21, detail: "Q4" } } as never;
    // Navy +1.5 trailing by 1 is covering; Army -1.5 up 1 is not.
    expect(tallyWeek([g], { 10: { selectedTeam: "Navy", isCorrect: null, wager: 4 } }, 0, null, live).projectedPoints).toBe(4);
    expect(tallyWeek([g], { 10: { selectedTeam: "Army", isCorrect: null, wager: 4 } }, 0, null, live).projectedPoints).toBe(-4);
  });
});

describe("wager endpoints", () => {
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

  async function loginAs(id = 1) {
    const res = await fetch(`${base}/api/auth/login`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: `u${id}@example.com`, password: "secret1" }),
    });
    return (res.headers.get("set-cookie") ?? "").split(";")[0];
  }
  const send = (method: string, path: string, cookie: string, body?: unknown) =>
    fetch(base + path, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const wager = (cookie: string, gameId: unknown, w: unknown, weekId = 1) => send("POST", `/api/weeks/${weekId}/wager`, cookie, { gameId, wager: w });

  function seed(weekFields: Partial<Parameters<typeof week>[0]> = {}) {
    user({ id: 1, name: "U1", email: "u1@example.com", passwordHash: hashPassword("secret1") });
    user({ id: 2, name: "U2", email: "u2@example.com", passwordHash: hashPassword("secret1") });
    user({ id: 3, name: "Admin", email: "u3@example.com", passwordHash: hashPassword("secret1"), isAdmin: true });
    const now = Date.now();
    week({ id: 1, pickDeadline: iso(now + 3 * H), upsetPickEnabled: false, ...weekFields });
    game({ id: 10, weekId: 1, awayTeam: "Navy", homeTeam: "Army", favoriteTeam: "Army", spread: 1.5, pickType: "ATS", isWagerGame: true, kickoff: iso(now + 3 * H) });
    game({ id: 11, weekId: 1, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3, kickoff: iso(now + 2 * H) });
  }

  it("requires a session", async () => {
    seed();
    expect((await fetch(`${base}/api/weeks/1/wager`, { method: "POST" })).status).toBe(401);
  });

  it("rejects wagers outside 1-5 or not whole numbers", async () => {
    seed();
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army" });
    const cookie = await loginAs();
    for (const bad of [0, 6, -1, 2.5, "3", null, true, undefined]) {
      expect((await wager(cookie, 10, bad)).status).toBe(400);
    }
    expect(p(1).wager).toBeUndefined();
    for (const ok of [1, 2, 3, 4, 5]) {
      expect((await wager(cookie, 10, ok)).status).toBe(200);
      expect(p(1).wager).toBe(ok);
    }
  });

  it("needs an existing pick on a wager game on the slate", async () => {
    seed();
    const cookie = await loginAs();
    expect((await wager(cookie, 10, 3)).status).toBe(400); // no pick yet
    pick({ id: 5, gameId: 10, userId: 2, selectedTeam: "Army" });
    expect((await wager(cookie, 10, 3)).status).toBe(400); // someone else's pick doesn't count
    expect(p(5).wager).toBeUndefined();
    pick({ id: 6, gameId: 11, userId: 1, selectedTeam: "C" });
    expect((await wager(cookie, 11, 3)).status).toBe(400); // not a wager game
    expect(p(6).wager).toBeUndefined();
    expect((await wager(cookie, 99, 3)).status).toBe(400);
    expect((await wager(cookie, "x", 3)).status).toBe(400);
    expect((await wager(cookie, 10, 3, 99)).status).toBe(404);
    db.games.find((g) => g.id === 10)!.isSelected = false;
    pick({ id: 7, gameId: 10, userId: 1, selectedTeam: "Army" });
    expect((await wager(cookie, 10, 3)).status).toBe(400); // not on the slate
  });

  it("locks at kickoff, at the pick deadline, and when the week is not open", async () => {
    seed();
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army", wager: 2 });
    const cookie = await loginAs();
    db.games.find((g) => g.id === 10)!.kickoff = iso(Date.now() - 1000);
    expect((await wager(cookie, 10, 5)).status).toBe(403);
    db.games.find((g) => g.id === 10)!.kickoff = iso(Date.now() + H);
    db.weeks[0].pickDeadline = iso(Date.now() - 1000);
    expect((await wager(cookie, 10, 5)).status).toBe(403);
    db.weeks[0].pickDeadline = iso(Date.now() + H);
    db.weeks[0].status = "locked";
    expect((await wager(cookie, 10, 5)).status).toBe(403);
    expect(p(1).wager).toBe(2);
    db.weeks[0].status = "open";
    expect((await wager(cookie, 10, 5)).status).toBe(200);
    expect(p(1).wager).toBe(5);
  });

  it("changing the team keeps the wager, and the wager shows on the dashboard", async () => {
    seed();
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 10, selectedTeam: "Army" })).status).toBe(200);
    expect((await wager(cookie, 10, 4)).status).toBe(200);
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 10, selectedTeam: "Navy" })).status).toBe(200);
    expect(db.picks).toHaveLength(1);
    expect(p(db.picks[0].id)).toMatchObject({ selectedTeam: "Navy", wager: 4 });
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.games.find((g: { id: number }) => g.id === 10).isWagerGame).toBe(true);
    expect(dash.myPicks.find((x: { gameId: number }) => x.gameId === 10).wager).toBe(4);
  });

  it("a wager game can't be your Lock of the Week", async () => {
    seed({ lockOfWeekEnabled: true });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army" });
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 10 })).status).toBe(400);
    expect(p(1).isLock).toBe(false);
  });

  it("shows everyone's wagers on the grid once picks are locked", async () => {
    seed();
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Army", wager: 5 });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Navy" }); // no wager saved: shows as 1
    pick({ id: 3, gameId: 11, userId: 1, selectedTeam: "C" });
    const cookie = await loginAs();
    expect((await send("GET", "/api/weeks/1/grid", cookie)).status).toBe(403); // not before the lock
    db.weeks[0].status = "locked";
    const grid = await (await send("GET", "/api/weeks/1/grid", cookie)).json();
    const row = (id: number) => grid.grid.find((r: { userId: number }) => r.userId === id);
    expect(row(1).picks[10]).toMatchObject({ selectedTeam: "Army", wager: 5 });
    expect(row(2).picks[10]).toMatchObject({ selectedTeam: "Navy", wager: 1 });
    expect(row(1).picks[11].wager).toBeNull(); // normal game
  });

  it("admin can mark a game as a wager game, which forces ATS and clears the point value", async () => {
    seed();
    const admin = await loginAs(3);
    const patch = (id: number, body: unknown) => send("PATCH", `/api/admin/games/${id}`, admin, body);
    const g = (id: number) => db.games.find((x) => x.id === id)!;
    expect((await patch(11, { isWagerGame: "yes" })).status).toBe(400);
    expect((await patch(11, { isWagerGame: true, pointValue: 3 })).status).toBe(200);
    expect(g(11)).toMatchObject({ isWagerGame: true, pickType: "ATS", pointValue: null });
    // A spread edit keeps it ATS.
    expect((await patch(11, { spread: 1.5 })).status).toBe(200);
    expect(g(11)).toMatchObject({ pickType: "ATS", spread: 1.5 });
    // Turning it off goes back to the normal rule for the spread.
    expect((await patch(11, { isWagerGame: false })).status).toBe(200);
    expect(g(11)).toMatchObject({ isWagerGame: false, pickType: "SU" });
    // Not once picks on the game are graded.
    pick({ id: 50, gameId: 11, userId: 1, selectedTeam: "C", isCorrect: true, pointsEarned: 1 });
    expect((await patch(11, { isWagerGame: true })).status).toBe(409);
    expect(g(11).isWagerGame).toBe(false);
    // Members can't.
    expect((await send("PATCH", "/api/admin/games/11", await loginAs(1), { isWagerGame: true })).status).toBe(403);
  });
});

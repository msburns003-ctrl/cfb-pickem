import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, fake, game, pick, resetDb, user, week } from "./fake-storage";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");
const { invalidate, prefixes } = await import("../server/cache");
const { assignMoneyGames, computeSeasonStats, computeStandings, gradeCompletedGames } = await import("../server/scoring");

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

// Georgia -7.5 at Florida, final 24-20: Georgia wins but the underdog covers.
// (Weeks used here set `pointValue` on games to stand in for a 3-point P4 game.)
const covered = { awayTeam: "Georgia", homeTeam: "Florida", favoriteTeam: "Georgia", spread: 7.5, status: "final" as const, awayScore: 24, homeScore: 20 };

describe("scoring with a Lock of the Week", () => {
  it("lock win on a 3-point game earns +6, a loss -3", async () => {
    user({ id: 1, name: "A" });
    user({ id: 2, name: "B" });
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, ...covered, pointValue: 3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida", isLock: true });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Georgia", isLock: true });
    await gradeCompletedGames(1);
    expect(p(1)).toMatchObject({ isCorrect: true, pointsEarned: 6 });
    expect(p(2)).toMatchObject({ isCorrect: false, pointsEarned: -3 });
  });

  it("lock on a 2-point game: +4 win, -2 loss", async () => {
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, ...covered, pointValue: 2 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida", isLock: true });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Georgia", isLock: true });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(4);
    expect(p(2).pointsEarned).toBe(-2);
  });

  it("a lock on a push earns 0, and non-lock picks are unchanged", async () => {
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, awayTeam: "Texas", homeTeam: "Oklahoma", favoriteTeam: "Texas", spread: 7, status: "final", awayScore: 27, homeScore: 20 });
    game({ id: 11, weekId: 1, ...covered, pointValue: 3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Texas", isLock: true });
    pick({ id: 2, gameId: 11, userId: 1, selectedTeam: "Florida" }); // correct, not the lock
    pick({ id: 3, gameId: 11, userId: 2, selectedTeam: "Georgia" }); // wrong, not the lock
    await gradeCompletedGames(1);
    expect(p(1)).toMatchObject({ isCorrect: false, pointsEarned: 0 });
    expect(p(2).pointsEarned).toBe(3);
    expect(p(3).pointsEarned).toBe(0);
  });

  it("ignores is_lock in a week without the feature (earlier weeks grade as before)", async () => {
    week({ id: 1 });
    game({ id: 10, weekId: 1, ...covered, isMoneyGame: true });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida", isLock: true });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Georgia", isLock: true });
    await gradeCompletedGames(1);
    expect(p(1).pointsEarned).toBe(2);
    expect(p(2).pointsEarned).toBe(0);
  });

  it("standings and stats include negative lock weeks", async () => {
    user({ id: 1, name: "A" });
    user({ id: 2, name: "B" });
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, ...covered, pointValue: 3 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Georgia", isLock: true }); // -3
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "Georgia" }); // 0
    await gradeCompletedGames(1);
    const rows = await computeStandings();
    expect(rows.find((r) => r.userId === 1)).toMatchObject({ totalPoints: -3, rank: 2, weeklyPoints: { 1: -3 } });
    expect(rows.find((r) => r.userId === 2)).toMatchObject({ totalPoints: 0, rank: 1 });

    const stats = await computeSeasonStats();
    const a = stats.members.find((m) => m.userId === 1)!;
    expect(a.totalPoints).toBe(-3);
    expect(a.lock).toEqual({ wins: 0, losses: 1, pushes: 0 });
    expect(a.weeks[0].points).toBe(-3);
    expect(stats.members.find((m) => m.userId === 2)!.lock).toEqual({ wins: 0, losses: 0, pushes: 0 });
  });
});

describe("money games in lock weeks", () => {
  it("assigns none when Lock of the Week is on, still assigns otherwise", async () => {
    week({ id: 1, moneyGameCount: 2, moneyGamesAssigned: false, lockOfWeekEnabled: true });
    week({ id: 2, moneyGameCount: 2, moneyGamesAssigned: false });
    for (const [id, weekId] of [[10, 1], [11, 1], [20, 2], [21, 2]]) {
      game({ id, weekId, awayTeam: `A${id}`, homeTeam: `H${id}`, favoriteTeam: `A${id}`, spread: 3, isMoneyGame: weekId === 1 }); // stale flags get cleared
    }
    await assignMoneyGames(1);
    await assignMoneyGames(2);
    expect(db.games.filter((g) => g.weekId === 1 && g.isMoneyGame)).toHaveLength(0);
    expect(db.games.filter((g) => g.weekId === 2 && g.isMoneyGame)).toHaveLength(2);
  });
});

describe("lock and upset endpoints", () => {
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

  function seed(weekFields: Parameters<typeof week>[0] extends infer W ? Partial<W> : never = {}) {
    for (const id of [1, 2]) user({ id, name: `U${id}`, email: `u${id}@example.com`, passwordHash: hashPassword("secret1") });
    const now = Date.now();
    week({ id: 1, pickDeadline: iso(now + 6 * H), lockOfWeekEnabled: true, ...weekFields });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, kickoff: iso(now - H) }); // started
    game({ id: 11, weekId: 1, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3, kickoff: iso(now + 3 * H) });
    game({ id: 12, weekId: 1, awayTeam: "E", homeTeam: "F", favoriteTeam: "E", spread: 3, kickoff: iso(now + 4 * H) });
    game({ id: 13, weekId: 1, awayTeam: "G", homeTeam: "H", favoriteTeam: "G", spread: 9, kickoff: iso(now + 5 * H), isSelected: false });
  }

  it("requires a session", async () => {
    seed();
    expect((await fetch(`${base}/api/weeks/1/lock-pick`, { method: "POST" })).status).toBe(401);
    expect((await fetch(`${base}/api/weeks/1/lock-pick`, { method: "DELETE" })).status).toBe(401);
  });

  it("is rejected when the feature is off or the week is not open", async () => {
    seed({ lockOfWeekEnabled: false });
    pick({ id: 1, gameId: 11, userId: 1, selectedTeam: "C" });
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(400);
    expect((await send("DELETE", "/api/weeks/1/lock-pick", cookie)).status).toBe(400);
    expect(p(1).isLock).toBe(false);

    db.weeks[0].lockOfWeekEnabled = true;
    db.weeks[0].status = "locked";
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(403);
    db.weeks[0].status = "open";
    db.weeks[0].pickDeadline = iso(Date.now() - 1000);
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(403);
    expect(p(1).isLock).toBe(false);
  });

  it("needs an existing pick on a slate game, and a valid body", async () => {
    seed();
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(400); // no pick yet
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 13 })).status).toBe(400); // not on the slate
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: "x" })).status).toBe(400);
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie)).status).toBe(400);
    expect((await send("POST", "/api/weeks/99/lock-pick", cookie, { gameId: 11 })).status).toBe(404);
    // Someone else's pick doesn't count.
    pick({ id: 5, gameId: 11, userId: 2, selectedTeam: "C" });
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(400);
    expect(p(5).isLock).toBe(false);
  });

  it("keeps one lock per member per week and lets it be cleared", async () => {
    seed();
    pick({ id: 1, gameId: 11, userId: 1, selectedTeam: "C" });
    pick({ id: 2, gameId: 12, userId: 1, selectedTeam: "E" });
    pick({ id: 3, gameId: 11, userId: 2, selectedTeam: "D", isLock: true });
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(200);
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 12 })).status).toBe(200);
    expect([p(1).isLock, p(2).isLock]).toEqual([false, true]);
    expect(p(3).isLock).toBe(true); // another member's lock is untouched

    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.myPicks.filter((x: { isLock: boolean }) => x.isLock).map((x: { gameId: number }) => x.gameId)).toEqual([12]);

    expect((await send("DELETE", "/api/weeks/1/lock-pick", cookie)).status).toBe(200);
    expect(db.picks.filter((x) => x.userId === 1 && x.isLock)).toHaveLength(0);
  });

  it("freezes a lock once its game has kicked off", async () => {
    seed();
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "A", isLock: true }); // game 10 already started
    pick({ id: 2, gameId: 11, userId: 1, selectedTeam: "C" });
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(403); // can't move it
    expect((await send("DELETE", "/api/weeks/1/lock-pick", cookie)).status).toBe(403); // can't clear it
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 10 })).status).toBe(403); // can't pick a started game
    expect([p(1).isLock, p(2).isLock]).toEqual([true, false]);
  });

  it("keeps the lock when the team on the locked game is changed", async () => {
    seed();
    pick({ id: 1, gameId: 11, userId: 1, selectedTeam: "C" });
    const cookie = await loginAs();
    await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 });
    const res = await send("POST", "/api/weeks/1/picks", cookie, { gameId: 11, selectedTeam: "D" });
    expect(res.status).toBe(200);
    expect(p(1)).toMatchObject({ selectedTeam: "D", isLock: true });
  });

  // This Week saves each tap through the single-game route, so a member can
  // pick and lock back to back, then flip teams, with no other save step.
  it("tap-to-save: pick, lock straight away, change team, lock survives", async () => {
    seed();
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 11, selectedTeam: "C" })).status).toBe(200);
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 11 })).status).toBe(200);
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 11, selectedTeam: "D" })).status).toBe(200);
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 11, selectedTeam: "C" })).status).toBe(200);
    const mine = db.picks.filter((x) => x.userId === 1);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ gameId: 11, selectedTeam: "C", isLock: true });
  });

  it("single-pick route rejects a started game, a bad team, an off-slate game and a closed week", async () => {
    seed();
    const cookie = await loginAs();
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 10, selectedTeam: "A" })).status).toBe(403);
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 11, selectedTeam: "Z" })).status).toBe(400);
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 13, selectedTeam: "G" })).status).toBe(400);
    db.weeks[0].status = "locked";
    expect((await send("POST", "/api/weeks/1/picks", cookie, { gameId: 11, selectedTeam: "C" })).status).toBe(403);
    expect(db.picks).toHaveLength(0);
  });

  it("shows the lock on the grid once picks are locked, with points", async () => {
    seed();
    pick({ id: 1, gameId: 11, userId: 1, selectedTeam: "C", isLock: true, isCorrect: false, pointsEarned: -1 });
    const cookie = await loginAs();
    expect((await send("GET", "/api/weeks/1/grid", cookie)).status).toBe(403); // not before the lock
    db.weeks[0].status = "locked";
    const grid = await (await send("GET", "/api/weeks/1/grid", cookie)).json();
    const row = grid.grid.find((r: { userId: number }) => r.userId === 1);
    expect(row.picks[11]).toMatchObject({ isLock: true, pointsEarned: -1 });
    expect(row.weekPoints).toBe(-1);
  });

  it("rejects the upset pick when the week turns it off, and offers no candidates", async () => {
    seed({ upsetPickEnabled: false });
    const cookie = await loginAs();
    const res = await send("POST", "/api/weeks/1/upset-pick", cookie, { gameId: 13 });
    expect(res.status).toBe(400);
    expect(db.upsets).toHaveLength(0);
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.availableForUpset).toEqual([]);

    db.weeks[0].upsetPickEnabled = true;
    invalidate(prefixes.dashboard);
    expect((await send("POST", "/api/weeks/1/upset-pick", cookie, { gameId: 13 })).status).toBe(200);
  });

  it("only lets an admin change the week settings, and not the lock setting after grading", async () => {
    seed();
    user({ id: 3, name: "Admin", email: "u3@example.com", passwordHash: hashPassword("secret1"), isAdmin: true });
    const member = await loginAs(1);
    const admin = await loginAs(3);
    expect((await send("PATCH", "/api/admin/weeks/1", member, { upsetPickEnabled: false })).status).toBe(403);
    expect((await send("PATCH", "/api/admin/weeks/1", admin, { upsetPickEnabled: false, lockOfWeekEnabled: "yes" })).status).toBe(400);
    const ok = await send("PATCH", "/api/admin/weeks/1", admin, { upsetPickEnabled: false });
    expect((await ok.json()).week).toMatchObject({ upsetPickEnabled: false, lockOfWeekEnabled: true });

    pick({ id: 1, gameId: 11, userId: 1, selectedTeam: "C", isCorrect: true, pointsEarned: 1 });
    expect((await send("PATCH", "/api/admin/weeks/1", admin, { lockOfWeekEnabled: false })).status).toBe(409);
    expect(db.weeks[0].lockOfWeekEnabled).toBe(true);
    expect((await send("PATCH", "/api/admin/weeks/1", admin, { lockOfWeekEnabled: true })).status).toBe(200); // unchanged is fine
  });
});

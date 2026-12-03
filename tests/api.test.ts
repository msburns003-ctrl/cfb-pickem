import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cristoBallResults, db, fake, game, pick, resetDb, user, week } from "./fake-storage";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");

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
beforeEach(() => {
  resetDb();
  resetAllLimits();
  user({ id: 1, name: "Matt", email: "matt@example.com", passwordHash: hashPassword("secret1") });
  user({ id: 2, name: "Admin", email: "admin@example.com", passwordHash: hashPassword("secret1"), isAdmin: true });
});

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
async function login(email = "matt@example.com", password = "secret1") {
  return fetch(`${base}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
}
const get = (path: string, cookie?: string) => fetch(base + path, { headers: cookie ? { cookie } : {} });

describe("sessions", () => {
  it("never returns password hashes or session tokens in JSON", async () => {
    const res = await login();
    const body = await res.json();
    expect(body.user.passwordHash).toBeUndefined();
    expect(body.user.authToken).toBeUndefined();
  });

  it("rejects a wrong password", async () => {
    expect((await login("matt@example.com", "nope")).status).toBe(401);
  });

  it("keeps every device logged in, logs out one device at a time, and signs others out on password change", async () => {
    const a = cookieOf(await login());
    const b = cookieOf(await login());
    expect(a.startsWith("__Host-")).toBe(true);
    expect((await get("/api/auth/me", a)).status).toBe(200);

    await fetch(`${base}/api/auth/logout`, { method: "POST", headers: { cookie: a } });
    expect((await get("/api/auth/me", b)).status).toBe(200);

    const changed = await fetch(`${base}/api/auth/change-password`, {
      method: "POST",
      headers: { cookie: b, "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: "secret1", newPassword: "secret2" }),
    });
    expect(changed.status).toBe(200);
    expect((await get("/api/auth/me", b)).status).toBe(401);
    expect((await get("/api/auth/me", cookieOf(changed))).status).toBe(200);
  });
});

describe("access control", () => {
  it("requires a session for member routes and an admin for admin routes", async () => {
    expect((await get("/api/standings")).status).toBe(401);
    const member = cookieOf(await login());
    expect((await get("/api/admin/members", member)).status).toBe(403);
    const admin = cookieOf(await login("admin@example.com"));
    expect((await get("/api/admin/members", admin)).status).toBe(200);
  });
});

describe("cristo-ball live results", () => {
  it("shares decided actuals with members once entries are locked", async () => {
    const cookie = cookieOf(await login());
    cristoBallResults({
      seasonYear: 2026,
      actualPicks: { sec: "Georgia" },
      actualSeasonAnswers: { power4CoachFired: true },
      lockDeadline: "2026-09-08T00:00:00.000Z", // in the past -> locked
    });
    const body = await (await get("/api/cristoball/me", cookie)).json();
    expect(body.locked).toBe(true);
    expect(body.results.actualPicks.sec).toBe("Georgia");
    expect(body.results.actualSeasonAnswers.power4CoachFired).toBe(true);
  });

  it("hides actuals before the lock deadline so picks can't be gamed", async () => {
    const cookie = cookieOf(await login());
    cristoBallResults({
      seasonYear: 2026,
      actualPicks: { sec: "Georgia" },
      lockDeadline: "2099-01-01T00:00:00.000Z", // future -> not locked
    });
    const body = await (await get("/api/cristoball/me", cookie)).json();
    expect(body.locked).toBe(false);
    expect(body.results).toBeNull();
  });
});

describe("league split", () => {
  it("only reveals counts for games that have kicked off", async () => {
    const now = Date.now();
    week({ id: 1, pickDeadline: new Date(now + 3600e3).toISOString() });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, kickoff: new Date(now - 3600e3).toISOString() });
    game({ id: 11, weekId: 1, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3, kickoff: new Date(now + 3600e3).toISOString() });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "A" });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "B" });
    pick({ id: 3, gameId: 11, userId: 1, selectedTeam: "C" });
    const res = await get("/api/weeks/1/consensus", cookieOf(await login()));
    expect(await res.json()).toEqual({ games: { 10: { awayCount: 1, homeCount: 1, totalPicks: 2 } } });
  });
});

describe("history", () => {
  it("requires a session", async () => {
    expect((await get("/api/history")).status).toBe(401);
  });

  it("says available:false when the history tables are empty or missing", async () => {
    const cookie = cookieOf(await login());
    const body = await (await get("/api/history", cookie)).json();
    expect(body).toEqual({ available: false });
  });

  it("returns champions, all-time, archive and weekly records from seed-like data", async () => {
    const { invalidate } = await import("../server/cache");
    invalidate("standings:");
    db.historySeasons.push(
      { seasonYear: 2019, status: "final", hasWeekly: false },
      { seasonYear: 2020, status: "no_season", hasWeekly: false },
      { seasonYear: 2023, status: "final", hasWeekly: true },
    );
    db.historyPlayers.push({ id: 1, displayName: "Matt", userId: 1 }, { id: 2, displayName: "Former", userId: null });
    db.historyResults.push(
      { seasonYear: 2019, playerId: 2, rank: 1, totalPoints: 100, withdrawn: false },
      { seasonYear: 2019, playerId: 1, rank: 2, totalPoints: 90, withdrawn: false },
      { seasonYear: 2023, playerId: 1, rank: 1, totalPoints: 120, withdrawn: false },
    );
    db.historyWeekly.push({ seasonYear: 2023, weekNumber: 1, playerId: 1, points: 11 }, { seasonYear: 2023, weekNumber: 1, playerId: 2, points: 7 });
    const res = await get("/api/history", cookieOf(await login()));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.available).toBe(true);
    expect(body.champions.map((c: any) => c.year)).toEqual([2019, 2020, 2023]);
    expect(body.champions[1].label).toBe("No season (COVID)");
    expect(body.champions[0].champion).toBe("Former");
    expect(body.allTime[0]).toMatchObject({ player: "Matt", titles: 1, careerPoints: 210 });
    expect(body.champions[0].topFive.map((t: any) => [t.place, t.player])).toEqual([[1, "Former"], [2, "Matt"]]);
    expect(body.finishLeaders[0]).toMatchObject({ player: "Matt", top3: 2, top5: 2, top10: 2, titles: 1 });
    expect(body.finishNote).toMatch(/ties share the place/);
    expect(body.callouts.reigningChamp).toEqual({ names: ["Matt"], year: 2023, points: 120 });
    expect(body.callouts.mostTitles).toEqual({ names: ["Former", "Matt"], value: 1 });
    expect(body.callouts.mostTop5).toEqual({ names: ["Matt"], value: 2 });
    expect(body.callouts.allTimePoints).toEqual({ names: ["Matt"], value: 210 });
    expect(body.archive[0].year).toBe(2023);
    expect(body.weeklyRecords.weeklyWins).toEqual([{ player: "Matt", wins: 1, seasons: [2023] }]);
    expect(JSON.stringify(body)).not.toMatch(/passwordHash|authToken|email/);
    invalidate("standings:");
  });
});

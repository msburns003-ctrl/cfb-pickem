import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, fake, game, pick, prop, propPick, resetDb, user, week } from "./fake-storage";
import type { UpsetPick } from "@shared/schema";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");
const { invalidate, prefixes } = await import("../server/cache");
const { loadWeekPickData, selectCurrentStandingsWeek, weekHasGradedPicks } = await import("../server/scoring");

const H = 3600_000;
const iso = (ms: number) => new Date(ms).toISOString();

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
  invalidate(prefixes.standings);
  user({ id: 1, name: "Ann", email: "ann@example.com", passwordHash: hashPassword("secret1") });
  user({ id: 2, name: "Bob", email: "bob@example.com", passwordHash: hashPassword("secret1") });
});

const cookieOf = (res: Response) => (res.headers.get("set-cookie") ?? "").split(";")[0];
async function login() {
  return fetch(`${base}/api/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email: "ann@example.com", password: "secret1" }),
  });
}
const get = (path: string, cookie?: string) => fetch(base + path, { headers: cookie ? { cookie } : {} });

function upset(fields: Partial<UpsetPick> & { id: number; weekId: number; userId: number; gameId: number }): UpsetPick {
  const u: UpsetPick = {
    underdogTeam: "BYU",
    favoriteTeam: "Indiana",
    spread: 7.5,
    result: "pending",
    pointsEarned: 0,
    submittedAt: "2026-12-18T12:00:00.000Z",
    ...fields,
  };
  db.upsets.push(u);
  return u;
}

describe("weekHasGradedPicks", () => {
  it("is false with no data or only ungraded picks", () => {
    expect(weekHasGradedPicks(undefined)).toBe(false);
    expect(
      weekHasGradedPicks({
        picks: [pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "BYU" })],
        upsets: [upset({ id: 1, weekId: 1, userId: 1, gameId: 10 })],
        propPicks: [propPick({ id: 1, propId: 1, userId: 1, selection: "over" })],
      }),
    ).toBe(false);
  });

  it("is true for a graded game pick worth 0 or negative points", () => {
    expect(
      weekHasGradedPicks({
        picks: [pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "BYU", isCorrect: false, pointsEarned: 0 })],
        upsets: [],
        propPicks: [],
      }),
    ).toBe(true);
    expect(
      weekHasGradedPicks({
        picks: [pick({ id: 2, gameId: 10, userId: 1, selectedTeam: "BYU", isCorrect: false, pointsEarned: -2 })],
        upsets: [],
        propPicks: [],
      }),
    ).toBe(true);
  });

  it("is true for a graded upset or prop pick", () => {
    expect(
      weekHasGradedPicks({
        picks: [],
        upsets: [upset({ id: 1, weekId: 1, userId: 1, gameId: 10, result: "loss", pointsEarned: 0 })],
        propPicks: [],
      }),
    ).toBe(true);
    expect(
      weekHasGradedPicks({
        picks: [],
        upsets: [],
        propPicks: [propPick({ id: 1, propId: 1, userId: 1, selection: "under", isCorrect: false, pointsEarned: 0 })],
      }),
    ).toBe(true);
  });
});

describe("selectCurrentStandingsWeek", () => {
  it("hides an open week with no graded picks before the deadline", async () => {
    const now = Date.now();
    week({ id: 1, weekNumber: 1, status: "graded" });
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now + 24 * H) });
    game({ id: 20, weekId: 2, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5 });
    pick({ id: 1, gameId: 20, userId: 1, selectedTeam: "BYU" });
    const weeks = await fake.listWeeks();
    const weekData = await loadWeekPickData(weeks.map((w) => w.id));
    expect(selectCurrentStandingsWeek(weeks, weekData, now)).toBeNull();
  });

  it("shows an open week before the deadline once any pick is graded", async () => {
    const now = Date.now();
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now + 24 * H), label: "CFP Round 1" });
    game({ id: 20, weekId: 2, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5 });
    pick({ id: 1, gameId: 20, userId: 1, selectedTeam: "BYU", isCorrect: true, pointsEarned: 2 });
    const weeks = await fake.listWeeks();
    const weekData = await loadWeekPickData(weeks.map((w) => w.id));
    expect(selectCurrentStandingsWeek(weeks, weekData, now)?.id).toBe(2);
  });

  it("still shows an open week after the deadline even with no graded picks", async () => {
    const now = Date.now();
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now - H) });
    const weeks = await fake.listWeeks();
    const weekData = await loadWeekPickData(weeks.map((w) => w.id));
    expect(selectCurrentStandingsWeek(weeks, weekData, now)?.id).toBe(2);
  });

  it("still shows a locked week with no graded picks", async () => {
    const now = Date.now();
    week({ id: 2, weekNumber: 2, status: "locked", pickDeadline: iso(now + 24 * H) });
    const weeks = await fake.listWeeks();
    const weekData = await loadWeekPickData(weeks.map((w) => w.id));
    expect(selectCurrentStandingsWeek(weeks, weekData, now)?.id).toBe(2);
  });

  it("never treats graded or setup weeks as current", async () => {
    const now = Date.now();
    week({ id: 1, weekNumber: 1, status: "graded", pickDeadline: iso(now - 48 * H) });
    week({ id: 2, weekNumber: 2, status: "setup", pickDeadline: iso(now + 24 * H) });
    game({ id: 10, weekId: 1, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "BYU", isCorrect: true, pointsEarned: 2 });
    const weeks = await fake.listWeeks();
    const weekData = await loadWeekPickData(weeks.map((w) => w.id));
    expect(selectCurrentStandingsWeek(weeks, weekData, now)).toBeNull();
  });

  it("prefers the later week when an earlier week is locked and a later open week has graded picks", async () => {
    const now = Date.now();
    week({ id: 1, weekNumber: 15, status: "locked", pickDeadline: iso(now - H) });
    week({ id: 2, weekNumber: 16, status: "open", pickDeadline: iso(now + 24 * H) });
    game({ id: 20, weekId: 2, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5 });
    pick({ id: 1, gameId: 20, userId: 1, selectedTeam: "BYU", isCorrect: true, pointsEarned: 2 });
    const weeks = await fake.listWeeks();
    const weekData = await loadWeekPickData(weeks.map((w) => w.id));
    expect(selectCurrentStandingsWeek(weeks, weekData, now)?.id).toBe(2);
  });
});

describe("GET /api/standings current week", () => {
  it("requires a session", async () => {
    expect((await get("/api/standings")).status).toBe(401);
  });

  it("omits an open week with no graded picks before the deadline, even if picks exist", async () => {
    const now = Date.now();
    week({ id: 1, weekNumber: 1, status: "graded", pickDeadline: iso(now - 7 * 24 * H) });
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now + 24 * H), label: "CFP Round 1" });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, status: "final", awayScore: 21, homeScore: 14 });
    game({ id: 20, weekId: 2, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5, status: "final", awayScore: 17, homeScore: 24 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "A", isCorrect: true, pointsEarned: 1 });
    pick({ id: 2, gameId: 20, userId: 1, selectedTeam: "BYU" });
    const cookie = cookieOf(await login());
    const body = await (await get("/api/standings", cookie)).json();
    expect(body.currentWeek).toBeNull();
    expect(body.weeks.map((w: { id: number }) => w.id)).toEqual([1]);
    expect(body.rows.find((r: { userId: number }) => r.userId === 1).totalPoints).toBe(1);
  });

  it("shows an open week before the deadline once a game pick is graded, matching totalPoints", async () => {
    const now = Date.now();
    week({ id: 1, weekNumber: 1, status: "graded", pickDeadline: iso(now - 7 * 24 * H) });
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now + 24 * H), label: "CFP Round 1" });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, status: "final", awayScore: 21, homeScore: 14 });
    game({ id: 20, weekId: 2, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5, status: "final", awayScore: 17, homeScore: 24 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "A", isCorrect: true, pointsEarned: 1 });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "B", isCorrect: false, pointsEarned: 0 });
    pick({ id: 3, gameId: 20, userId: 1, selectedTeam: "BYU", isCorrect: true, pointsEarned: 2 });
    pick({ id: 4, gameId: 20, userId: 2, selectedTeam: "Indiana", isCorrect: false, pointsEarned: 0 });
    const cookie = cookieOf(await login());
    const body = await (await get("/api/standings", cookie)).json();
    expect(body.currentWeek).toMatchObject({ id: 2, label: "CFP Round 1", status: "open" });
    expect(body.weeks.map((w: { id: number }) => w.id)).toEqual([1]);
    const ann = body.rows.find((r: { userId: number }) => r.userId === 1);
    const bob = body.rows.find((r: { userId: number }) => r.userId === 2);
    expect(ann.weeklyPoints[2]).toBe(2);
    expect(ann.totalPoints).toBe(3);
    expect(bob.weeklyPoints[2]).toBe(0);
    expect(bob.totalPoints).toBe(0);
  });

  it("shows the open week when only an upset pick is graded", async () => {
    const now = Date.now();
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now + 24 * H) });
    game({ id: 20, weekId: 2, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5, status: "final", awayScore: 17, homeScore: 24 });
    upset({ id: 1, weekId: 2, userId: 1, gameId: 20, result: "win", pointsEarned: 2 });
    const cookie = cookieOf(await login());
    const body = await (await get("/api/standings", cookie)).json();
    expect(body.currentWeek?.id).toBe(2);
    expect(body.rows.find((r: { userId: number }) => r.userId === 1)).toMatchObject({
      totalPoints: 2,
      weeklyPoints: { 2: 2 },
    });
  });

  it("shows the open week when only a prop pick is graded", async () => {
    const now = Date.now();
    week({ id: 2, weekNumber: 2, status: "open", pickDeadline: iso(now + 24 * H) });
    prop({ id: 1, weekId: 2, points: 1, result: "over", actualValue: 250 });
    propPick({ id: 1, propId: 1, userId: 1, selection: "over", isCorrect: true, pointsEarned: 1 });
    const cookie = cookieOf(await login());
    const body = await (await get("/api/standings", cookie)).json();
    expect(body.currentWeek?.id).toBe(2);
    expect(body.rows.find((r: { userId: number }) => r.userId === 1)).toMatchObject({
      totalPoints: 1,
      weeklyPoints: { 2: 1 },
    });
  });

  it("keeps rank-change arrows based on fully graded weeks", async () => {
    const now = Date.now();
    week({ id: 1, weekNumber: 1, status: "graded", pickDeadline: iso(now - 14 * 24 * H) });
    week({ id: 2, weekNumber: 2, status: "graded", pickDeadline: iso(now - 7 * 24 * H) });
    week({ id: 3, weekNumber: 3, status: "open", pickDeadline: iso(now + 24 * H) });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, status: "final" });
    game({ id: 11, weekId: 2, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3, status: "final" });
    game({ id: 12, weekId: 3, awayTeam: "Indiana", homeTeam: "BYU", favoriteTeam: "Indiana", spread: 7.5, status: "final" });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "A", isCorrect: true, pointsEarned: 1 });
    pick({ id: 2, gameId: 10, userId: 2, selectedTeam: "B", isCorrect: false, pointsEarned: 0 });
    pick({ id: 3, gameId: 11, userId: 1, selectedTeam: "D", isCorrect: false, pointsEarned: 0 });
    pick({ id: 4, gameId: 11, userId: 2, selectedTeam: "C", isCorrect: true, pointsEarned: 1 });
    pick({ id: 5, gameId: 12, userId: 1, selectedTeam: "BYU", isCorrect: true, pointsEarned: 2 });
    pick({ id: 6, gameId: 12, userId: 2, selectedTeam: "Indiana", isCorrect: false, pointsEarned: 0 });
    const cookie = cookieOf(await login());
    const body = await (await get("/api/standings", cookie)).json();
    expect(body.currentWeek?.id).toBe(3);
    const ann = body.rows.find((r: { userId: number }) => r.userId === 1);
    const bob = body.rows.find((r: { userId: number }) => r.userId === 2);
    // After week 1 Ann led; current totals include week 2 and the partial week 3.
    expect(ann).toMatchObject({ totalPoints: 3, rank: 1, previousRank: 1 });
    expect(bob).toMatchObject({ totalPoints: 1, rank: 2, previousRank: 2 });
  });
});

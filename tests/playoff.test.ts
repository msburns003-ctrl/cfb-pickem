import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, fake, game, pick, prop, propPick, resetDb, user, week } from "./fake-storage";
import { PLAYOFF_POT_BUY_IN, PLAYOFF_POT_SEED, computePlayoffStandings, playoffExtraAmount, playoffExtraContributors, playoffPotMathLine, playoffPotTotal } from "@shared/playoff";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");
const { invalidate, prefixes } = await import("../server/cache");
const { computeStandings } = await import("../server/scoring");

beforeEach(() => {
  resetDb();
  resetAllLimits();
  invalidate(prefixes.standings);
});

describe("playoff pot math", () => {
  it("is the commissioner's $300 plus $30 for each paid player", () => {
    expect(PLAYOFF_POT_SEED).toBe(300);
    expect(PLAYOFF_POT_BUY_IN).toBe(30);
    expect(playoffPotTotal(0)).toBe(300);
    expect(playoffPotTotal(1)).toBe(330);
    expect(playoffPotTotal(4)).toBe(420);
    expect(playoffPotTotal(0, 0)).toBe(300);
    expect(playoffPotTotal(1, 50)).toBe(380);
    expect(playoffPotTotal(4, 50)).toBe(470);
    expect(playoffPotTotal(15, 50)).toBe(800);
  });

  it("treats missing or invalid extra amounts as $0", () => {
    expect(playoffExtraAmount(undefined)).toBe(0);
    expect(playoffExtraAmount(null)).toBe(0);
    expect(playoffExtraAmount(0)).toBe(0);
    expect(playoffExtraAmount(50)).toBe(50);
    expect(playoffExtraAmount(-1)).toBe(0);
    expect(playoffExtraAmount(12.5)).toBe(0);
    expect(playoffExtraAmount("50")).toBe(0);
  });
});

describe("playoff points", () => {
  const players = [
    { userId: 1, name: "Ann", paid: true },
    { userId: 2, name: "Bob", paid: false },
    { userId: 3, name: "Cy", paid: true },
  ];

  it("sums graded game picks from this season's playoff weeks only", () => {
    const result = computePlayoffStandings({
      seasonYear: 2026,
      players,
      weeks: [
        { seasonYear: 2026, isPlayoff: false, picks: [{ userId: 1, pointsEarned: 9, isCorrect: true }] },
        { seasonYear: 2025, isPlayoff: true, picks: [{ userId: 1, pointsEarned: 8, isCorrect: true }] },
        { seasonYear: 2026, isPlayoff: null, picks: [{ userId: 2, pointsEarned: 7, isCorrect: true }] },
        {
          seasonYear: 2026,
          isPlayoff: true,
          picks: [
            { userId: 1, pointsEarned: 2, isCorrect: true },
            { userId: 1, pointsEarned: 0, isCorrect: false },
            { userId: 1, pointsEarned: null, isCorrect: null },
            { userId: 2, pointsEarned: 5, isCorrect: true },
            { userId: 2, pointsEarned: -2, isCorrect: false },
            { userId: 3, pointsEarned: 3, isCorrect: true },
            { userId: 99, pointsEarned: 4, isCorrect: true },
          ],
        },
        {
          seasonYear: 2026,
          isPlayoff: true,
          picks: [
            { userId: 1, pointsEarned: 4, isCorrect: true },
            { userId: 3, pointsEarned: 3, isCorrect: true },
          ],
        },
      ],
    });

    expect(result.rows.map((row) => ({
      name: row.name,
      playoffPoints: row.playoffPoints,
      correctPicks: row.correctPicks,
      rank: row.rank,
      paid: row.paid,
      potLeader: row.potLeader,
    }))).toEqual([
      { name: "Ann", playoffPoints: 6, correctPicks: 2, rank: 1, paid: true, potLeader: true },
      { name: "Cy", playoffPoints: 6, correctPicks: 2, rank: 1, paid: true, potLeader: true },
      { name: "Bob", playoffPoints: 3, correctPicks: 1, rank: 3, paid: false, potLeader: false },
    ]);
    expect(result.pot).toEqual({ seed: 300, buyIn: 30, paidCount: 2, extraTotal: 0, extraContributors: [], total: 360 });
  });

  it("gives the pot to the best paid score when an unpaid player has more points", () => {
    const result = computePlayoffStandings({
      seasonYear: 2026,
      players,
      weeks: [
        {
          seasonYear: 2026,
          isPlayoff: true,
          picks: [
            { userId: 2, pointsEarned: 10, isCorrect: true },
            { userId: 1, pointsEarned: 4, isCorrect: true },
            { userId: 3, pointsEarned: 2, isCorrect: true },
          ],
        },
      ],
    });
    expect(result.rows.find((row) => row.name === "Bob")).toMatchObject({ rank: 1, paid: false, potLeader: false, playoffPoints: 10 });
    expect(result.rows.find((row) => row.name === "Ann")!.potLeader).toBe(true);
    expect(result.rows.find((row) => row.name === "Cy")!.potLeader).toBe(false);
    expect(result.pot.total).toBe(360);
  });

  it("stays at the $300 seed with no leader when nobody has paid", () => {
    const result = computePlayoffStandings({
      seasonYear: 2026,
      players: players.map((player) => ({ ...player, paid: false })),
      weeks: [{ seasonYear: 2026, isPlayoff: true, picks: [{ userId: 1, pointsEarned: 5, isCorrect: true }] }],
    });
    expect(result.pot).toMatchObject({ paidCount: 0, extraTotal: 0, extraContributors: [], total: 300 });
    expect(result.rows.every((row) => !row.potLeader)).toBe(true);
    expect(result.rows[0]).toMatchObject({ name: "Ann", rank: 1, playoffPoints: 5 });
  });

  it("adds extra contributions to the pot without changing who is paid in", () => {
    const result = computePlayoffStandings({
      seasonYear: 2026,
      players: [
        { userId: 1, name: "Ann", paid: true, extraAmount: 50 },
        { userId: 2, name: "Bob", paid: false, extraAmount: 0 },
        { userId: 3, name: "Cy", paid: true, extraAmount: 20 },
      ],
      weeks: [],
    });
    expect(result.pot).toEqual({
      seed: 300,
      buyIn: 30,
      paidCount: 2,
      extraTotal: 70,
      extraContributors: [
        { userId: 1, name: "Ann", extraAmount: 50 },
        { userId: 3, name: "Cy", extraAmount: 20 },
      ],
      total: 430,
    });
    expect(result.rows.find((row) => row.name === "Ann")).toMatchObject({ paid: true, potLeader: true });
    expect(result.rows.find((row) => row.name === "Bob")).toMatchObject({ paid: false, potLeader: false });
  });

  it("ignores invalid extra amounts when totaling the pot", () => {
    const result = computePlayoffStandings({
      seasonYear: 2026,
      players: [
        { userId: 1, name: "Ann", paid: true, extraAmount: -10 },
        { userId: 2, name: "Bob", paid: true, extraAmount: 12.5 },
        { userId: 3, name: "Cy", paid: true },
      ],
      weeks: [],
    });
    expect(result.pot).toEqual({ seed: 300, buyIn: 30, paidCount: 3, extraTotal: 0, extraContributors: [], total: 390 });
  });

  it("lists extra contributors with no extras, one extra, and several extras", () => {
    const none = computePlayoffStandings({
      seasonYear: 2026,
      players: [
        { userId: 1, name: "Ann", paid: true },
        { userId: 2, name: "Bob", paid: true, extraAmount: 0 },
      ],
      weeks: [],
    });
    expect(none.pot.extraContributors).toEqual([]);
    expect(none.pot.extraTotal).toBe(0);
    expect(playoffPotMathLine(none.pot)).toBe("$300 from the commissioner + 2 players × $30");

    const one = computePlayoffStandings({
      seasonYear: 2026,
      players: [
        { userId: 1, name: "Ann", paid: true },
        { userId: 2, name: "Rob", paid: true, extraAmount: 50 },
        { userId: 3, name: "Cy", paid: false },
      ],
      weeks: [],
    });
    expect(one.pot.extraTotal).toBe(50);
    expect(one.pot.extraContributors).toEqual([{ userId: 2, name: "Rob", extraAmount: 50 }]);
    expect(playoffPotMathLine(one.pot)).toBe("$300 from the commissioner + 2 players × $30 + $50 extra from Rob");

    const many = computePlayoffStandings({
      seasonYear: 2026,
      players: [
        { userId: 1, name: "Haines", paid: true, extraAmount: 25 },
        { userId: 2, name: "Rob", paid: true, extraAmount: 50 },
        { userId: 3, name: "Ada", paid: false, extraAmount: 25 },
        { userId: 4, name: "Ann", paid: true, extraAmount: 0 },
      ],
      weeks: [],
    });
    expect(many.pot.extraTotal).toBe(100);
    expect(many.pot.extraContributors).toEqual([
      { userId: 2, name: "Rob", extraAmount: 50 },
      { userId: 3, name: "Ada", extraAmount: 25 },
      { userId: 1, name: "Haines", extraAmount: 25 },
    ]);
    expect(playoffPotMathLine(many.pot)).toBe(
      "$300 from the commissioner + 3 players × $30 + $50 extra from Rob + $25 extra from Ada + $25 extra from Haines",
    );
  });

  it("sorts extra contributors by amount, then name, and skips $0 extras", () => {
    expect(playoffExtraContributors([
      { userId: 1, name: "Zoe", paid: true, extraAmount: 10 },
      { userId: 2, name: "Ann", paid: false, extraAmount: 10 },
      { userId: 3, name: "Bob", paid: true, extraAmount: 0 },
      { userId: 4, name: "Cy", paid: true },
    ])).toEqual([
      { userId: 2, name: "Ann", extraAmount: 10 },
      { userId: 1, name: "Zoe", extraAmount: 10 },
    ]);
  });
});

describe("playoff endpoints", () => {
  let server: Server;
  let base = "";
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    server = createServer(app);
    await registerRoutes(server, app);
    await new Promise<void>((resolve) => server.listen(0, resolve));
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
  const send = (method: string, path: string, cookie?: string, body?: unknown) =>
    fetch(base + path, {
      method,
      headers: { ...(cookie ? { cookie } : {}), ...(body !== undefined ? { "content-type": "application/json" } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

  function seed() {
    user({ id: 1, name: "Ann", email: "u1@example.com", passwordHash: hashPassword("secret1"), hiddenFromGrid: true });
    user({ id: 2, name: "Bob", email: "u2@example.com", passwordHash: hashPassword("secret1") });
    user({ id: 3, name: "Ada", email: "u3@example.com", passwordHash: hashPassword("secret1"), isAdmin: true });
    week({ id: 1, weekNumber: 1, label: "Week 1", isPlayoff: false, status: "graded" });
    week({ id: 2, weekNumber: 16, label: "Round 1", isPlayoff: true, status: "graded" });
    week({ id: 3, weekNumber: 1, label: "2025 title", isPlayoff: true, seasonYear: 2025, status: "graded" });
    game({ id: 10, weekId: 1, awayTeam: "A", homeTeam: "B", favoriteTeam: "A", spread: 3, pointValue: 1 });
    game({ id: 20, weekId: 2, awayTeam: "Ohio State", homeTeam: "Indiana", favoriteTeam: "Ohio State", spread: 7, pointValue: 2 });
    game({ id: 21, weekId: 2, awayTeam: "Georgia", homeTeam: "Ole Miss", favoriteTeam: "Georgia", spread: 3, pointValue: 2 });
    game({ id: 30, weekId: 3, awayTeam: "C", homeTeam: "D", favoriteTeam: "C", spread: 3, pointValue: 5 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "A", isCorrect: true, pointsEarned: 1 });
    pick({ id: 2, gameId: 20, userId: 1, selectedTeam: "Indiana", isCorrect: true, pointsEarned: 2 });
    pick({ id: 3, gameId: 21, userId: 1, selectedTeam: "Georgia", isCorrect: false, pointsEarned: 0 });
    pick({ id: 4, gameId: 20, userId: 2, selectedTeam: "Ohio State", isCorrect: false, pointsEarned: 0 });
    pick({ id: 5, gameId: 21, userId: 2, selectedTeam: "Ole Miss", isCorrect: true, pointsEarned: 2 });
    pick({ id: 6, gameId: 20, userId: 3, selectedTeam: "Indiana", isCorrect: true, pointsEarned: 2 });
    pick({ id: 7, gameId: 30, userId: 1, selectedTeam: "C", isCorrect: true, pointsEarned: 5 });
    db.upsets.push({
      id: 1,
      weekId: 2,
      userId: 2,
      gameId: 20,
      underdogTeam: "Indiana",
      favoriteTeam: "Ohio State",
      spread: 7,
      result: "win",
      pointsEarned: 3,
      submittedAt: "2026-12-20T12:00:00.000Z",
    });
    prop({ id: 1, weekId: 2, result: "over", actualValue: 200 });
    propPick({ id: 1, propId: 1, userId: 2, selection: "over", isCorrect: true, pointsEarned: 1 });
    db.playoffPot.push({ id: 50, userId: 2, seasonYear: 2025, paid: true, extraAmount: 75 });
  }

  it("requires a login", async () => {
    seed();
    expect((await send("GET", "/api/playoff/standings")).status).toBe(401);
    expect((await send("PATCH", "/api/admin/members/2", undefined, { playoffPotPaid: true })).status).toBe(401);
  });

  it("counts playoff game picks for every member, including someone hidden from the grid", async () => {
    seed();
    const ann = await loginAs(1);
    const res = await send("GET", "/api/playoff/standings", ann);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(JSON.stringify(body)).not.toContain("passwordHash");
    // Last season's buy-in does not count. Upset and prop points do not count.
    expect(body.pot).toEqual({ seed: 300, buyIn: 30, paidCount: 0, extraTotal: 0, extraContributors: [], total: 300 });
    expect(body.seasonYear).toBe(2026);
    expect(body.rows).toEqual([
      { userId: 3, name: "Ada", playoffPoints: 2, correctPicks: 1, paid: false, rank: 1, potLeader: false },
      { userId: 1, name: "Ann", playoffPoints: 2, correctPicks: 1, paid: false, rank: 1, potLeader: false },
      { userId: 2, name: "Bob", playoffPoints: 2, correctPicks: 1, paid: false, rank: 1, potLeader: false },
    ]);

    const season = await computeStandings();
    // Regular-season grading is unchanged: playoff picks, the upset and the prop all still count here.
    expect(season.find((row) => row.name === "Ann")!.totalPoints).toBe(1 + 2 + 5);
    expect(season.find((row) => row.name === "Bob")!.totalPoints).toBe(2 + 3 + 1);
    expect(season.find((row) => row.name === "Ada")!.totalPoints).toBe(2);
  });

  it("lets only an admin mark the buy-in and a playoff week", async () => {
    seed();
    const ann = await loginAs(1);
    const admin = await loginAs(3);

    expect((await send("PATCH", "/api/admin/members/2", ann, { playoffPotPaid: true })).status).toBe(403);
    expect(db.playoffPot.filter((entry) => entry.seasonYear === 2026)).toEqual([]);
    expect((await send("PATCH", "/api/admin/members/2", admin, { playoffPotPaid: "yes" })).status).toBe(400);
    expect((await send("PATCH", "/api/admin/weeks/2", ann, { isPlayoff: false })).status).toBe(403);
    expect(db.weeks.find((w) => w.id === 2)!.isPlayoff).toBe(true);

    const paid = await send("PATCH", "/api/admin/members/2", admin, { playoffPotPaid: true });
    expect(paid.status).toBe(200);
    const paidBody = await paid.json();
    expect(paidBody.member).toMatchObject({ id: 2, name: "Bob", playoffPotPaid: true });
    expect(paidBody.member.passwordHash).toBeUndefined();
    expect(paidBody.seasonYear).toBe(2026);

    const renamed = await send("PATCH", "/api/admin/members/2", admin, { name: "Robert" });
    expect(renamed.status).toBe(200);
    expect((await renamed.json()).member).toMatchObject({ name: "Robert", playoffPotPaid: true });

    const board = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(board.pot).toEqual({ seed: 300, buyIn: 30, paidCount: 1, extraTotal: 0, extraContributors: [], total: 330 });
    expect(board.rows.find((row: { name: string }) => row.name === "Robert")).toMatchObject({
      paid: true,
      potLeader: true,
      playoffPoints: 2,
      rank: 1,
    });
    expect(board.rows.filter((row: { potLeader: boolean }) => row.potLeader)).toHaveLength(1);

    const cleared = await send("PATCH", "/api/admin/members/2", admin, { playoffPotPaid: false });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).member.playoffPotPaid).toBe(false);
    const after = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(after.pot).toEqual({ seed: 300, buyIn: 30, paidCount: 0, extraTotal: 0, extraContributors: [], total: 300 });
    expect(after.rows.every((row: { paid: boolean; potLeader: boolean }) => !row.paid && !row.potLeader)).toBe(true);

    const weekOff = await send("PATCH", "/api/admin/weeks/2", admin, { isPlayoff: false });
    expect(weekOff.status).toBe(200);
    expect((await weekOff.json()).week.isPlayoff).toBe(false);
    const dropped = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(dropped.rows.every((row: { playoffPoints: number }) => row.playoffPoints === 0)).toBe(true);
    // Season totals did not change when the week stopped being a playoff week.
    const season = await computeStandings();
    expect(season.find((row) => row.userId === 2)!.totalPoints).toBe(2 + 3 + 1);
  });

  it("lets only an admin record extra pot contributions", async () => {
    seed();
    const ann = await loginAs(1);
    const admin = await loginAs(3);

    const members = await (await send("GET", "/api/admin/members", admin)).json();
    expect(members.members.find((row: { id: number }) => row.id === 2)).toMatchObject({
      playoffPotPaid: false,
      playoffPotExtra: 0,
    });

    expect((await send("PATCH", "/api/admin/members/2", undefined, { playoffPotExtra: 50 })).status).toBe(401);
    expect((await send("PATCH", "/api/admin/members/2", ann, { playoffPotExtra: 50 })).status).toBe(403);
    expect(db.playoffPot.filter((entry) => entry.seasonYear === 2026)).toEqual([]);

    expect((await send("PATCH", "/api/admin/members/2", admin, { playoffPotExtra: -1 })).status).toBe(400);
    expect((await send("PATCH", "/api/admin/members/2", admin, { playoffPotExtra: 12.5 })).status).toBe(400);
    expect((await send("PATCH", "/api/admin/members/2", admin, { playoffPotExtra: "50" })).status).toBe(400);
    expect(db.playoffPot.filter((entry) => entry.seasonYear === 2026)).toEqual([]);

    const paid = await send("PATCH", "/api/admin/members/2", admin, { playoffPotPaid: true });
    expect(paid.status).toBe(200);
    expect((await paid.json()).member).toMatchObject({ playoffPotPaid: true, playoffPotExtra: 0 });

    const extra = await send("PATCH", "/api/admin/members/2", admin, { playoffPotExtra: 50 });
    expect(extra.status).toBe(200);
    expect((await extra.json()).member).toMatchObject({ id: 2, playoffPotPaid: true, playoffPotExtra: 50 });

    const board = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(board.pot).toEqual({
      seed: 300,
      buyIn: 30,
      paidCount: 1,
      extraTotal: 50,
      extraContributors: [{ userId: 2, name: "Bob", extraAmount: 50 }],
      total: 380,
    });
    expect(board.rows.find((row: { userId: number }) => row.userId === 2)).toMatchObject({ paid: true, potLeader: true });

    const unpaidKeepExtra = await send("PATCH", "/api/admin/members/2", admin, { playoffPotPaid: false });
    expect(unpaidKeepExtra.status).toBe(200);
    expect((await unpaidKeepExtra.json()).member).toMatchObject({ playoffPotPaid: false, playoffPotExtra: 50 });
    const afterUnpaid = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(afterUnpaid.pot).toEqual({
      seed: 300,
      buyIn: 30,
      paidCount: 0,
      extraTotal: 50,
      extraContributors: [{ userId: 2, name: "Bob", extraAmount: 50 }],
      total: 350,
    });

    const secondExtra = await send("PATCH", "/api/admin/members/1", admin, { playoffPotExtra: 25 });
    expect(secondExtra.status).toBe(200);
    const many = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(many.pot).toEqual({
      seed: 300,
      buyIn: 30,
      paidCount: 0,
      extraTotal: 75,
      extraContributors: [
        { userId: 2, name: "Bob", extraAmount: 50 },
        { userId: 1, name: "Ann", extraAmount: 25 },
      ],
      total: 375,
    });

    const cleared = await send("PATCH", "/api/admin/members/2", admin, { playoffPotExtra: 0 });
    expect(cleared.status).toBe(200);
    expect((await cleared.json()).member.playoffPotExtra).toBe(0);
    const afterClear = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(afterClear.pot).toEqual({
      seed: 300,
      buyIn: 30,
      paidCount: 0,
      extraTotal: 25,
      extraContributors: [{ userId: 1, name: "Ann", extraAmount: 25 }],
      total: 325,
    });

    const clearedAnn = await send("PATCH", "/api/admin/members/1", admin, { playoffPotExtra: 0 });
    expect(clearedAnn.status).toBe(200);
    const afterBothClear = await (await send("GET", "/api/playoff/standings", ann)).json();
    expect(afterBothClear.pot).toEqual({ seed: 300, buyIn: 30, paidCount: 0, extraTotal: 0, extraContributors: [], total: 300 });

    const season = await computeStandings();
    expect(season.find((row) => row.userId === 2)!.totalPoints).toBe(2 + 3 + 1);
  });
});

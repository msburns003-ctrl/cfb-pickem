import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import express from "express";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { db, fake, game, pick, prop, propPick, resetDb, user, week } from "./fake-storage";

vi.mock("../server/storage", () => ({ storage: fake }));
const { registerRoutes } = await import("../server/routes");
const { hashPassword } = await import("../server/auth");
const { resetAllLimits } = await import("../server/rate-limit");
const { invalidate, prefixes } = await import("../server/cache");
const { computeSeasonStats, computeStandings, gradeCompletedGames, gradeProp } = await import("../server/scoring");
const { propCapMs, propLockMs } = await import("../shared/outcome");

const H = 3600e3;
const iso = (ms: number) => new Date(ms).toISOString();
const pp = (id: number) => db.propPicks.find((x) => x.id === id)!;

beforeEach(() => {
  resetDb();
  resetAllLimits();
  for (const k of [prefixes.dashboard, prefixes.grid, prefixes.standings]) invalidate(k);
});

describe("prop lock time (per prop)", () => {
  // Week 14 of 2026: deadline Sat noon ET; Utah vs Texas Tech kicks Fri 8 PM ET.
  const games = [
    { id: 1, kickoff: "2026-12-05T01:00:00.000Z" }, // Utah vs Texas Tech, Fri 8 PM ET
    { id: 2, kickoff: "2026-12-05T17:00:00.000Z" }, // kicks at the deadline (noon ET)
    { id: 3, kickoff: "2026-12-05T20:00:00.000Z" }, // Sat 3:30-ish, after the deadline
  ];
  const w = { pickDeadline: "2026-12-05T17:00:00.000Z", propLockTime: null as string | null };
  const at = (gameId: number | null, week = w) => new Date(propLockMs({ gameId }, week, games)).toISOString();

  it("locks each prop at the earlier of its game's kickoff and the pick deadline", () => {
    expect(at(1)).toBe("2026-12-05T01:00:00.000Z"); // Dampier: his own kickoff
    expect(at(2)).toBe("2026-12-05T17:00:00.000Z"); // Toney: kickoff == deadline
    expect(at(3)).toBe("2026-12-05T17:00:00.000Z"); // later game: capped at the deadline
  });
  it("a prop with no game, or an unknown game, locks at the cap", () => {
    expect(at(null)).toBe(w.pickDeadline);
    expect(at(99)).toBe(w.pickDeadline);
  });
  it("an admin-set prop lock time caps every prop, but never past the pick deadline", () => {
    const early = { ...w, propLockTime: "2026-12-04T23:00:00.000Z" };
    expect(at(1, early)).toBe("2026-12-04T23:00:00.000Z");
    expect(at(3, early)).toBe("2026-12-04T23:00:00.000Z");
    const mid = { ...w, propLockTime: "2026-12-05T15:00:00.000Z" };
    expect(at(1, mid)).toBe("2026-12-05T01:00:00.000Z"); // own kickoff is still earlier
    expect(at(3, mid)).toBe("2026-12-05T15:00:00.000Z");
    const late = { ...w, propLockTime: "2026-12-09T01:00:00.000Z" };
    expect(new Date(propCapMs(late)).toISOString()).toBe(w.pickDeadline);
    expect(at(3, late)).toBe(w.pickDeadline);
  });
});

describe("grading props", () => {
  function setup() {
    week({ id: 1 });
    prop({ id: 1, weekId: 1, line: 194.5, points: 2 });
    propPick({ id: 1, propId: 1, userId: 1, selection: "over" });
    propPick({ id: 2, propId: 1, userId: 2, selection: "under" });
  }
  it("over: correct pick earns the prop's points, the other earns 0", async () => {
    setup();
    await gradeProp(1, 200);
    expect(db.props[0]).toMatchObject({ result: "over", actualValue: 200 });
    expect(pp(1)).toMatchObject({ isCorrect: true, pointsEarned: 2 });
    expect(pp(2)).toMatchObject({ isCorrect: false, pointsEarned: 0 });
  });
  it("under", async () => {
    setup();
    await gradeProp(1, 150);
    expect(db.props[0].result).toBe("under");
    expect([pp(1).pointsEarned, pp(2).pointsEarned]).toEqual([0, 2]);
  });
  it("push: equal to the line earns nobody points", async () => {
    setup();
    await gradeProp(1, 194.5);
    expect(db.props[0].result).toBe("push");
    expect([pp(1).pointsEarned, pp(2).pointsEarned]).toEqual([0, 0]);
  });
  it("regrades when the result is corrected, and clearing returns picks to ungraded", async () => {
    setup();
    await gradeProp(1, 200);
    await gradeProp(1, 150);
    expect([pp(1).pointsEarned, pp(2).pointsEarned]).toEqual([0, 2]);
    await gradeProp(1, null);
    expect(db.props[0].result).toBe("pending");
    expect(pp(1)).toMatchObject({ isCorrect: null, pointsEarned: null });
  });
  it("grading the week's games leaves props alone, and a lock never doubles them", async () => {
    week({ id: 1, lockOfWeekEnabled: true });
    game({ id: 10, weekId: 1, awayTeam: "Georgia", homeTeam: "Florida", favoriteTeam: "Georgia", spread: 7.5, status: "final", awayScore: 24, homeScore: 20 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida", isLock: true });
    prop({ id: 1, weekId: 1 });
    propPick({ id: 1, propId: 1, userId: 1, selection: "over" });
    await gradeCompletedGames(1);
    expect(db.picks[0].pointsEarned).toBe(2);
    expect(pp(1)).toMatchObject({ isCorrect: null, pointsEarned: null }); // untouched by game grading
    await gradeProp(1, 300);
    expect(pp(1).pointsEarned).toBe(1); // not doubled
  });
});

describe("totals include props", () => {
  it("standings and season stats count prop points; weeks without props are unchanged", async () => {
    user({ id: 1, name: "A" });
    user({ id: 2, name: "B" });
    week({ id: 1 }); // no props
    week({ id: 2 });
    game({ id: 10, weekId: 1, awayTeam: "Georgia", homeTeam: "Florida", favoriteTeam: "Georgia", spread: 7.5, status: "final", awayScore: 24, homeScore: 20 });
    pick({ id: 1, gameId: 10, userId: 1, selectedTeam: "Florida" });
    await gradeCompletedGames(1);
    const before = await computeStandings([1]);
    expect(before.find((r) => r.userId === 1)!.totalPoints).toBe(1);

    prop({ id: 1, weekId: 2, points: 3 });
    prop({ id: 2, weekId: 2 });
    propPick({ id: 1, propId: 1, userId: 1, selection: "over" });
    propPick({ id: 2, propId: 1, userId: 2, selection: "under" });
    propPick({ id: 3, propId: 2, userId: 1, selection: "over" }); // pushes
    await gradeProp(1, 250);
    await gradeProp(2, 194.5);
    const rows = await computeStandings();
    expect(rows.find((r) => r.userId === 1)).toMatchObject({ totalPoints: 4, weeklyPoints: { 1: 1, 2: 3 } });
    expect(rows.find((r) => r.userId === 2)).toMatchObject({ totalPoints: 0 });

    const stats = await computeSeasonStats();
    const a = stats.members.find((m) => m.userId === 1)!;
    expect(a.totalPoints).toBe(4);
    expect(a.props).toEqual({ wins: 1, losses: 0, pushes: 1, points: 3 });
    expect(a.overall).toEqual({ wins: 1, losses: 0, pushes: 0 }); // game record excludes props
    expect(a.weeks.map((w) => w.points)).toEqual([1, 3]);
    expect(stats.members.find((m) => m.userId === 2)!.props).toEqual({ wins: 0, losses: 1, pushes: 0, points: 0 });
  });
});

describe("prop endpoints", () => {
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
  const send = (method: string, path: string, cookie: string, body?: unknown) =>
    fetch(base + path, { method, headers: { cookie, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

  // Game 10 kicks off an hour from now (the earliest), game 11 much later. Props
  // point at the later game but must still lock at the earliest kickoff.
  function seed(weekFields: Record<string, unknown> = {}) {
    for (const id of [1, 2]) user({ id, name: `U${id}`, email: `u${id}@example.com`, passwordHash: hashPassword("secret1") });
    user({ id: 3, name: "Admin", email: "u3@example.com", passwordHash: hashPassword("secret1"), isAdmin: true });
    const now = Date.now();
    week({ id: 1, pickDeadline: iso(now + 48 * H), ...weekFields });
    game({ id: 10, weekId: 1, awayTeam: "Jacksonville State", homeTeam: "Liberty", favoriteTeam: "Liberty", spread: 3, kickoff: iso(now + H) });
    game({ id: 11, weekId: 1, awayTeam: "Texas", homeTeam: "Georgia", favoriteTeam: "Georgia", spread: 3, kickoff: iso(now + 30 * H) });
    prop({ id: 1, weekId: 1, gameId: 11 });
  }

  it("requires a session and a valid selection", async () => {
    seed();
    expect((await fetch(`${base}/api/props/1/pick`, { method: "POST" })).status).toBe(401);
    const cookie = await loginAs(1);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "maybe" })).status).toBe(400);
    expect((await send("POST", "/api/props/99/pick", cookie, { selection: "over" })).status).toBe(404);
  });

  it("saves and changes a pick before the lock, and shows it on the dashboard", async () => {
    seed();
    const cookie = await loginAs(1);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(200);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "under" })).status).toBe(200);
    expect(db.propPicks).toHaveLength(1);
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.props).toHaveLength(1);
    expect(dash.myPropPicks).toMatchObject([{ propId: 1, userId: 1, selection: "under" }]);
    // Prop 1's game (id 11) kicks at +30h, before the +48h deadline.
    expect(dash.props[0].lockTime).toBe(db.games[1].kickoff);
    expect(dash.propLockTime).toBe(db.weeks[0].pickDeadline);
  });

  it("locks each prop at its own game's kickoff, not the week's first kickoff", async () => {
    seed();
    prop({ id: 2, weekId: 1, gameId: 10 }); // the earlier game
    db.games[0].kickoff = iso(Date.now() - 1000); // game 10 has started; game 11 hasn't
    const cookie = await loginAs(1);
    expect((await send("POST", "/api/props/2/pick", cookie, { selection: "over" })).status).toBe(403);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(200);
    expect(db.propPicks).toMatchObject([{ propId: 1 }]);
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    const lockOf = (id: number) => dash.props.find((p: { id: number }) => p.id === id).lockTime;
    expect(lockOf(2)).toBe(db.games[0].kickoff);
    expect(lockOf(1)).toBe(db.games[1].kickoff);
  });

  it("caps a later game's prop at the pick deadline", async () => {
    seed();
    db.weeks[0].pickDeadline = iso(Date.now() + 20 * H); // before game 11's +30h kickoff
    const cookie = await loginAs(1);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(200);
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.props[0].lockTime).toBe(db.weeks[0].pickDeadline);
    db.weeks[0].pickDeadline = iso(Date.now() - 1000);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "under" })).status).toBe(403);
    expect(db.propPicks[0].selection).toBe("over");
  });

  it("a prop with no game locks at the cap", async () => {
    seed();
    prop({ id: 2, weekId: 1, gameId: null });
    db.games.forEach((g) => (g.kickoff = iso(Date.now() - 1000))); // every game started
    const cookie = await loginAs(1);
    expect((await send("POST", "/api/props/2/pick", cookie, { selection: "over" })).status).toBe(200);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(403);
  });

  it("uses an admin-set prop lock time as a cap", async () => {
    seed({ propLockTime: iso(Date.now() + 10 * H) }); // earlier than prop 1's +30h kickoff
    const cookie = await loginAs(1);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(200);
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.props[0].lockTime).toBe(db.weeks[0].propLockTime);
    db.weeks[0].propLockTime = iso(Date.now() - 1000);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "under" })).status).toBe(403);
    expect(db.propPicks[0].selection).toBe("over");
  });

  it("only accepts picks while the week is open", async () => {
    seed();
    const cookie = await loginAs(1);
    for (const status of ["setup", "locked", "graded"] as const) {
      db.weeks[0].status = status;
      expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(403);
    }
    db.weeks[0].status = "open";
    db.weeks[0].pickDeadline = iso(Date.now() - 1000); // the week's own deadline caps it
    db.weeks[0].propLockTime = iso(Date.now() + 5 * H);
    expect((await send("POST", "/api/props/1/pick", cookie, { selection: "over" })).status).toBe(403);
  });

  it("the Lock of the Week endpoint can't be pointed at a prop", async () => {
    seed({ lockOfWeekEnabled: true });
    propPick({ id: 1, propId: 1, userId: 1, selection: "over" });
    const cookie = await loginAs(1);
    // Prop id 1 isn't a game on the slate, and there's no game id 1 here.
    expect((await send("POST", "/api/weeks/1/lock-pick", cookie, { gameId: 1 })).status).toBe(400);
    expect(db.picks.some((p) => p.isLock)).toBe(false);
  });

  it("hides others' prop picks on the grid until the props lock, then shows them", async () => {
    seed();
    propPick({ id: 1, propId: 1, userId: 2, selection: "over" });
    const cookie = await loginAs(1);
    db.weeks[0].status = "locked"; // grid is served; but props still open?
    // A manually locked week closes props too.
    const grid = await (await send("GET", "/api/weeks/1/grid", cookie)).json();
    expect(grid.props).toHaveLength(1);
    expect(grid.grid.find((r: { userId: number }) => r.userId === 2).propPicks[1]).toMatchObject({ selection: "over" });
  });

  it("admin: create, edit, grade, regrade, and delete only when nobody has picked", async () => {
    seed();
    const admin = await loginAs(3);
    const member = await loginAs(1);
    expect((await send("POST", "/api/admin/weeks/1/props", member, { playerName: "X", statLabel: "Y", line: 1 })).status).toBe(403);
    expect((await send("POST", "/api/admin/weeks/1/props", admin, { playerName: "X" })).status).toBe(400);
    expect((await send("POST", "/api/admin/weeks/1/props", admin, { playerName: "X", statLabel: "Y", line: 1, gameId: 999 })).status).toBe(400);
    const created = await (await send("POST", "/api/admin/weeks/1/props", admin, { playerName: "Devon Dampier", team: "Utah", statLabel: "Passing Yards", line: 231.5, gameId: 11 })).json();
    expect(created.prop).toMatchObject({ weekId: 1, points: 1, result: "pending" });

    const id = created.prop.id;
    await send("POST", `/api/props/${id}/pick`, member, { selection: "over" });
    expect((await send("DELETE", `/api/admin/props/${id}`, admin)).status).toBe(409);

    expect((await send("POST", `/api/admin/props/${id}/result`, admin, { actualValue: 300 })).status).toBe(200);
    expect(db.propPicks[0]).toMatchObject({ isCorrect: true, pointsEarned: 1 });
    // Changing the line on a graded prop regrades it.
    await send("PATCH", `/api/admin/props/${id}`, admin, { line: 320.5, points: 2 });
    expect(db.propPicks[0]).toMatchObject({ isCorrect: false, pointsEarned: 0 });
    expect(db.props.find((p) => p.id === id)!.result).toBe("under");
    expect((await send("POST", `/api/admin/props/${id}/result`, admin, { actualValue: "x" })).status).toBe(400);

    // An unpicked prop can be deleted.
    expect((await send("DELETE", "/api/admin/props/1", admin)).status).toBe(200);
    expect(db.props.find((p) => p.id === 1)).toBeUndefined();
  });

  it("admin can set and clear the week's prop lock time", async () => {
    seed();
    const admin = await loginAs(3);
    const t = iso(Date.now() + 5 * H);
    const set = await (await send("PATCH", "/api/admin/weeks/1", admin, { propLockTime: t })).json();
    expect(set.week.propLockTime).toBe(t);
    expect((await send("PATCH", "/api/admin/weeks/1", admin, { propLockTime: "nonsense" })).status).toBe(400);
    const cleared = await (await send("PATCH", "/api/admin/weeks/1", admin, { propLockTime: null })).json();
    expect(cleared.week.propLockTime).toBeNull();
    const detail = await (await send("GET", "/api/admin/weeks/1", admin)).json();
    expect(detail.propLockTime).toBe(db.weeks[0].pickDeadline);
    expect(detail.props[0].lockTime).toBe(db.games[1].kickoff);
    expect(detail.props).toMatchObject([{ id: 1, pickCount: 0 }]);
  });

  it("earlier weeks (no props) are unchanged", async () => {
    seed();
    db.props = [];
    const cookie = await loginAs(1);
    const dash = await (await send("GET", "/api/weeks/1/dashboard", cookie)).json();
    expect(dash.props).toEqual([]);
    expect(dash.myPropPicks).toEqual([]);
  });
});

import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { computeHistory, NO_SEASON_LABEL, type HistoryInput } from "../shared/history";

const P = (id: number, displayName: string, userId: number | null = null) => ({ id, displayName, userId });
const R = (seasonYear: number, playerId: number, rank: number, totalPoints: number, withdrawn = false) => ({ seasonYear, playerId, rank, totalPoints, withdrawn });
const W = (seasonYear: number, weekNumber: number, playerId: number, points: number) => ({ seasonYear, weekNumber, playerId, points });

const base = (): HistoryInput => ({
  seasons: [
    { seasonYear: 2021, status: "final", hasWeekly: false },
    { seasonYear: 2019, status: "final", hasWeekly: false },
    { seasonYear: 2020, status: "no_season", hasWeekly: false },
    { seasonYear: 2023, status: "final", hasWeekly: true },
  ],
  players: [P(1, "Ann", 10), P(2, "Bob"), P(3, "Cy")],
  results: [
    R(2019, 1, 1, 100), R(2019, 2, 2, 90), R(2019, 3, 3, 80),
    R(2021, 2, 1, 110), R(2021, 1, 2, 105), R(2021, 3, 3, 40, true),
    R(2023, 1, 1, 120), R(2023, 2, 2, 118), R(2023, 3, 3, 60),
  ],
  weekly: [],
});

describe("champions", () => {
  it("lists seasons in order, with 2020 as no season and runner-ups", () => {
    const h = computeHistory(base());
    expect(h.champions.map((c) => c.year)).toEqual([2019, 2020, 2021, 2023]);
    expect(h.champions[1]).toEqual({ year: 2020, noSeason: true, label: NO_SEASON_LABEL });
    expect(h.champions[0]).toMatchObject({ champion: "Ann", totalPoints: 100, runnerUp: "Bob" });
    expect(h.champions[2]).toMatchObject({ champion: "Bob", runnerUp: "Ann" });
  });

  it("adds an in-progress row without counting a title, but not when the year is already in history", () => {
    const input = base();
    input.current = { year: 2026, leader: { name: "Ann", points: 30 }, weekly: [] };
    const h = computeHistory(input);
    expect(h.champions.at(-1)).toMatchObject({ year: 2026, inProgress: true, label: "In progress", leader: "Ann" });
    expect(h.allTime.find((r) => r.player === "Ann")!.titles).toBe(2);
    input.current.year = 2023;
    expect(computeHistory(input).champions.some((c) => "inProgress" in c)).toBe(false);
  });

  it("shows a shared title as both champions", () => {
    const input = base();
    input.results = [R(2019, 1, 1, 100), R(2019, 2, 1, 100), R(2019, 3, 3, 80)];
    expect(computeHistory(input).champions[0]).toMatchObject({ champion: "Ann & Bob", champions: ["Ann", "Bob"], runnerUp: null });
  });
});

describe("all-time", () => {
  it("totals points, titles and finishes, including partial seasons", () => {
    const h = computeHistory(base());
    expect(h.allTime.map((r) => r.player)).toEqual(["Ann", "Bob", "Cy"]);
    const ann = h.allTime[0];
    expect(ann).toMatchObject({ seasonsPlayed: 3, titles: 2, titleYears: [2019, 2023], runnerUps: 1, careerPoints: 325, bestFinish: 1, avgFinish: 1.3, isMember: true });
    expect(ann.avgPoints).toBe(108.3);
    const cy = h.allTime[2];
    expect(cy).toMatchObject({ careerPoints: 180, partialSeasons: 1, avgFinish: 3, titles: 0 });
    expect(h.note).toMatch(/not perfectly comparable/);
    expect(h.note).toMatch(/Partial seasons/);
  });

  it("ignores results filed under a no-season year", () => {
    const input = base();
    input.results.push(R(2020, 1, 1, 999));
    expect(computeHistory(input).allTime[0].careerPoints).toBe(325);
  });
});

describe("archive", () => {
  it("has full standings per season, newest first, with no-season label", () => {
    const h = computeHistory(base());
    expect(h.archive.map((a) => a.year)).toEqual([2023, 2021, 2020, 2019]);
    expect(h.archive[1].standings.map((s) => s.player)).toEqual(["Bob", "Ann", "Cy"]);
    expect(h.archive[1].standings[2].withdrawn).toBe(true);
    expect(h.archive[2]).toMatchObject({ noSeason: true, label: NO_SEASON_LABEL, standings: [] });
  });
});

describe("weekly records", () => {
  const weekly = (): HistoryInput => {
    const i = base();
    i.weekly = [
      W(2023, 1, 1, 8), W(2023, 1, 2, 6), W(2023, 1, 3, 5),
      W(2023, 2, 1, 11), W(2023, 2, 2, 7),
      W(2023, 3, 1, 9), W(2023, 3, 2, 9), // tie for top: no win
      W(2023, 4, 1, 10), W(2023, 4, 2, 3),
      W(2023, 5, 2, 12), W(2023, 5, 1, 4), // Bob wins
      // week 6: only Bob has a row (did not play: Ann) -> no outright win (nobody to beat)
      W(2023, 6, 2, 13),
      // data for a season not flagged hasWeekly must be ignored
      W(2021, 1, 1, 99),
    ];
    return i;
  };

  it("counts outright wins only and reports ties", () => {
    const rec = computeHistory(weekly()).weeklyRecords;
    expect(rec.seasonsCovered).toEqual([2023]);
    expect(rec.weeklyWins).toEqual([{ player: "Ann", wins: 3, seasons: [2023] }, { player: "Bob", wins: 1, seasons: [2023] }]);
    expect(rec.tiedTopWeeks).toBe(1);
    expect(rec.note).toMatch(/ties for the top score are not counted/);
  });

  it("finds streaks within a season and breaks them on ties and gaps", () => {
    const rec = computeHistory(weekly()).weeklyRecords;
    expect(rec.streaks).toEqual([{ player: "Ann", season: 2023, length: 2, startWeek: 1, endWeek: 2 }]);
    const i = weekly();
    i.weekly.push(W(2023, 8, 1, 9), W(2023, 8, 2, 1), W(2023, 9, 1, 9), W(2023, 9, 2, 1));
    // weeks 7 missing; Ann wins 8 and 9 => streak 2 starting at 8
    expect(computeHistory(i).weeklyRecords.streaks.map((s) => `${s.startWeek}-${s.endWeek}`)).toContain("8-9");
  });

  it("lists best weeks, 10+ weeks, and ignores weeks with no row for a player", () => {
    const rec = computeHistory(weekly()).weeklyRecords;
    expect(rec.bestWeeks[0]).toEqual({ player: "Bob", season: 2023, week: 6, points: 13 });
    expect(rec.bestWeeks).toHaveLength(10);
    expect(rec.bigWeeks[0]).toEqual({ player: "Ann", count: 2, weeksPlayed: 5, seasons: [2023] });
    expect(rec.bigWeeks.find((b) => b.player === "Bob")!.count).toBe(2);
  });

  it("includes live current-season weekly points, linked by user id, labeled by year", () => {
    const i = weekly();
    i.current = {
      year: 2026,
      weekly: [
        { weekNumber: 1, name: "Ann", userId: 10, points: 14 },
        { weekNumber: 1, name: "Zed", userId: 99, points: 5 },
      ],
    };
    const rec = computeHistory(i).weeklyRecords;
    expect(rec.seasonsCovered).toEqual([2023, 2026]);
    expect(rec.bestWeeks[0]).toEqual({ player: "Ann", season: 2026, week: 1, points: 14 });
    expect(rec.weeklyWins.find((w) => w.player === "Ann")!.seasons).toEqual([2023, 2026]);
  });

  it("is empty when no season has weekly data", () => {
    const rec = computeHistory(base()).weeklyRecords;
    expect(rec.seasonsCovered).toEqual([]);
    expect(rec.bestWeeks).toEqual([]);
  });
});

describe("history sql files", () => {
  const tables = ["historical_seasons", "historical_players", "player_aliases", "historical_results", "historical_weekly_scores"];
  it("exist, and the migration enables RLS on all five tables", () => {
    expect(existsSync("script/seed-history.sql")).toBe(true);
    const migration = readFileSync("supabase_migration_history.sql", "utf8");
    for (const t of tables) {
      expect(migration).toContain(`alter table public.${t} enable row level security`);
    }
    expect(migration).not.toMatch(/create policy/i);
  });
});

describe("top five and finish leaders", () => {
  it("lists the top five per season, including ties at the cut, and skips 2020 and in-progress", () => {
    const input = base();
    input.players = [P(1, "Ann"), P(2, "Bob"), P(3, "Cy"), P(4, "Di"), P(5, "Ed"), P(6, "Flo"), P(7, "Gus")];
    input.results = [
      R(2019, 1, 1, 100), R(2019, 2, 2, 90), R(2019, 3, 3, 80), R(2019, 4, 3, 80), R(2019, 5, 5, 70), R(2019, 6, 5, 70), R(2019, 7, 7, 60),
    ];
    input.current = { year: 2026, leader: { name: "Ann", points: 30 }, weekly: [] };
    const h = computeHistory(input);
    const y = h.champions.find((c) => c.year === 2019) as any;
    expect(y.topFive.map((t: any) => [t.place, t.player, t.totalPoints])).toEqual([
      [1, "Ann", 100], [2, "Bob", 90], [3, "Cy", 80], [3, "Di", 80], [5, "Ed", 70], [5, "Flo", 70],
    ]);
    expect(h.champions.find((c) => c.year === 2020)).toEqual({ year: 2020, noSeason: true, label: NO_SEASON_LABEL });
    expect("topFive" in h.champions.find((c) => c.year === 2026)!).toBe(false);
  });

  it("counts top 3/5/10 by stored rank, excludes 2020 and 2026, and sorts by the default order", () => {
    const input = base();
    input.players = [P(1, "Ann"), P(2, "Bob"), P(3, "Cy"), P(4, "Di")];
    input.results = [
      R(2019, 1, 1, 100), R(2019, 2, 3, 90), R(2019, 3, 3, 90), R(2019, 4, 9, 10),
      R(2021, 1, 4, 50), R(2021, 2, 1, 60), R(2021, 3, 6, 40), R(2021, 4, 11, 5),
      R(2020, 4, 1, 999), // ignored: no season
    ];
    input.current = { year: 2026, leader: { name: "Di", points: 99 }, weekly: [] };
    input.results.push(R(2026, 4, 1, 99)); // ignored: 2026 has no final season row
    const h = computeHistory(input);
    expect(h.finishLeaders.map((f) => [f.player, f.top3, f.top5, f.top10, f.titles])).toEqual([
      ["Bob", 2, 2, 2, 1], // top3 2, top5 2, top10 2, title 1
      ["Ann", 1, 2, 2, 1],
      ["Cy", 1, 1, 2, 0],
      ["Di", 0, 0, 1, 0],
    ]);
    expect(h.finishNote).toMatch(/ties share the place/);
    expect(h.finishNote).toMatch(/2020/);
  });

  it("breaks full ties by titles then name", () => {
    const input = base();
    input.players = [P(1, "Zed"), P(2, "Amy"), P(3, "Bea")];
    input.results = [R(2019, 1, 1, 10), R(2019, 2, 3, 9), R(2019, 3, 3, 9), R(2021, 1, 3, 1), R(2021, 2, 1, 2), R(2021, 3, 2, 1)];
    const h = computeHistory(input);
    // all have top3 = 2; titles: Zed 1, Amy 1, Bea 0 -> Amy, Zed, Bea
    expect(h.finishLeaders.map((f) => f.player)).toEqual(["Amy", "Zed", "Bea"]);
  });
});

describe("callouts", () => {
  it("uses the latest final season as reigning champ and skips 2020 and in-progress 2026", () => {
    const input = base();
    input.current = { year: 2026, leader: { name: "Cy", points: 50 }, weekly: [] };
    const { callouts } = computeHistory(input);
    expect(callouts.reigningChamp).toEqual({ names: ["Ann"], year: 2023, points: 120 });
    expect(callouts.mostTitles).toEqual({ names: ["Ann"], value: 2 });
    expect(callouts.allTimePoints).toEqual({ names: ["Ann"], value: 325 });
    // Ann (1,2,1), Bob (2,1,2), Cy (3,3,3) all have three top-5 and top-10 finishes
    expect(callouts.mostTop5).toEqual({ names: ["Ann", "Bob", "Cy"], value: 3 });
    expect(callouts.mostTop10).toEqual({ names: ["Ann", "Bob", "Cy"], value: 3 });
  });

  it("lists every tied name, A-Z, and does not treat a 2020 or 2026 result as a title or points lead", () => {
    const input = base();
    input.players = [P(1, "Zed"), P(2, "Amy"), P(3, "Bea")];
    input.results = [
      R(2019, 1, 1, 100), R(2019, 2, 1, 100), R(2019, 3, 3, 10),
      R(2021, 2, 1, 80), R(2021, 1, 2, 70),
      R(2020, 3, 1, 999),
    ];
    input.seasons = [
      { seasonYear: 2019, status: "final", hasWeekly: false },
      { seasonYear: 2020, status: "no_season", hasWeekly: false },
      { seasonYear: 2021, status: "final", hasWeekly: false },
    ];
    input.current = { year: 2026, leader: { name: "Bea", points: 400 }, weekly: [] };
    input.results.push(R(2026, 3, 1, 400));
    const { callouts } = computeHistory(input);
    // latest final season is 2021
    expect(callouts.reigningChamp).toEqual({ names: ["Amy"], year: 2021, points: 80 });
    // 2019 was a shared title (Zed & Amy), Amy also won 2021 => Amy 2, Zed 1
    expect(callouts.mostTitles).toEqual({ names: ["Amy"], value: 2 });
    // points: Zed 170, Amy 180, Bea 10 (2020/2026 ignored)
    expect(callouts.allTimePoints).toEqual({ names: ["Amy"], value: 180 });
  });

  it("shows a shared reigning title and a points tie with every name", () => {
    const input = base();
    input.seasons = [
      { seasonYear: 2019, status: "final", hasWeekly: false },
      { seasonYear: 2021, status: "final", hasWeekly: false },
    ];
    input.results = [R(2019, 1, 1, 100), R(2019, 2, 2, 90), R(2021, 1, 1, 110), R(2021, 2, 1, 110)];
    const { callouts } = computeHistory(input);
    expect(callouts.reigningChamp).toEqual({ names: ["Ann", "Bob"], year: 2021, points: 110 });
    // Ann 210, Bob 200 — no points tie. Force one:
    input.results = [R(2019, 1, 1, 100), R(2019, 2, 1, 100)];
    input.seasons = [{ seasonYear: 2019, status: "final", hasWeekly: false }];
    const tied = computeHistory(input).callouts;
    expect(tied.reigningChamp).toEqual({ names: ["Ann", "Bob"], year: 2019, points: 100 });
    expect(tied.mostTitles).toEqual({ names: ["Ann", "Bob"], value: 1 });
    expect(tied.allTimePoints).toEqual({ names: ["Ann", "Bob"], value: 100 });
  });
});

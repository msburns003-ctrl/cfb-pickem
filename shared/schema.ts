import { z } from "zod";

// ---------- Users ----------
export interface User {
  id: number;
  name: string;
  email: string;
  passwordHash: string;
  isAdmin: boolean;
  authToken: string | null;
  mustChangePassword: boolean;
  // Booted/bought-out members: excluded from the weekly picks grid (and its
  // PDF export) so their empty/inactive row doesn't clutter that week's
  // comparison. They still appear in season standings and can still log in
  // to view their own history — this flag only affects that one view.
  hiddenFromGrid: boolean;
}

export const insertUserSchema = z.object({
  name: z.string().min(1),
  email: z.string().email(),
  passwordHash: z.string().min(1),
  isAdmin: z.boolean().optional(),
  hiddenFromGrid: z.boolean().optional(),
});
export type InsertUser = z.infer<typeof insertUserSchema>;
export type PublicUser = Omit<User, "passwordHash" | "authToken">;

// ---------- Weeks ----------
export type WeekStatus = "setup" | "open" | "locked" | "graded";

export interface Week {
  id: number;
  seasonYear: number;
  weekNumber: number;
  label: string;
  pickDeadline: string; // ISO datetime string
  moneyGameCount: number;
  status: WeekStatus;
  payoutAmount: number | null;
  payoutPaid: boolean;
  moneyGamesAssigned: boolean;
  // Per-week rules. Defaults (upset on, lock off) match how every earlier
  // week was played, so historical grading never changes. Read these as
  // `=== false` / `=== true` so a database that hasn't had the migration yet
  // behaves like the defaults.
  upsetPickEnabled: boolean;
  lockOfWeekEnabled: boolean;
  // Optional cap on when player props lock (ISO). Each prop locks at its own
  // game's kickoff, never later than this (if set) or the pick deadline;
  // see `propLockMs` in shared/outcome.ts.
  propLockTime: string | null;
  // College Football Playoff week. Graded game picks in these weeks are the
  // playoff side pot (`shared/playoff.ts`). Read as `=== true` so a database
  // that hasn't had the migration yet behaves as a regular week. Grading
  // itself does not look at this flag.
  isPlayoff: boolean;
}

export const insertWeekSchema = z.object({
  seasonYear: z.number().int(),
  weekNumber: z.number().int(),
  label: z.string().min(1),
  pickDeadline: z.string().min(1),
  moneyGameCount: z.number().int().optional(),
  status: z.enum(["setup", "open", "locked", "graded"]).optional(),
  payoutAmount: z.number().nullable().optional(),
  payoutPaid: z.boolean().optional(),
  moneyGamesAssigned: z.boolean().optional(),
  upsetPickEnabled: z.boolean().optional(),
  lockOfWeekEnabled: z.boolean().optional(),
  propLockTime: z.string().nullable().optional(),
  isPlayoff: z.boolean().optional(),
});
export type InsertWeek = z.infer<typeof insertWeekSchema>;

// ---------- Playoff side pot (one row per member per season) ----------
export interface PlayoffPotEntry {
  id: number;
  userId: number;
  seasonYear: number;
  paid: boolean;
  /** Extra dollars added on top of the $30 buy-in. Default 0. */
  extraAmount: number;
}

// ---------- Games ----------
export type PickType = "SU" | "ATS";
export type GameStatus = "scheduled" | "final";
export type AtsResult = "favorite" | "underdog" | "push";

export interface Game {
  id: number;
  weekId: number;
  sourceFixtureId: string | null;
  awayTeam: string;
  homeTeam: string;
  awayRank: number | null;
  homeRank: number | null;
  favoriteTeam: string;
  spread: number; // absolute points favorite is favored by
  kickoff: string; // ISO datetime string
  broadcast: string | null;
  pickType: PickType;
  isSelected: boolean;
  sortOrder: number;
  status: GameStatus;
  awayScore: number | null;
  homeScore: number | null;
  winner: string | null;
  atsResult: AtsResult | null;
  isMoneyGame: boolean;
  // Per-game base points (1-10), set by an admin. Null = the legacy rule: 2 for
  // a money game, else 1 (`gamePointValue` in shared/outcome.ts).
  pointValue: number | null;
  // Wager game: each player risks 1-5 points on their pick (WAGER_MIN/WAGER_MAX in
  // shared/outcome.ts). Right scores +wager, wrong scores -wager, a push 0. The
  // game's point value, money-game bonus and Lock of the Week do not apply.
  // Read as `=== true` so a database without the column behaves as false.
  isWagerGame: boolean;
}

export const insertGameSchema = z.object({
  weekId: z.number().int(),
  sourceFixtureId: z.string().nullable().optional(),
  awayTeam: z.string().min(1),
  homeTeam: z.string().min(1),
  awayRank: z.number().int().nullable().optional(),
  homeRank: z.number().int().nullable().optional(),
  favoriteTeam: z.string().min(1),
  spread: z.number(),
  kickoff: z.string().min(1),
  broadcast: z.string().nullable().optional(),
  pickType: z.enum(["SU", "ATS"]),
  isSelected: z.boolean().optional(),
  sortOrder: z.number().int().optional(),
  status: z.enum(["scheduled", "final"]).optional(),
  awayScore: z.number().int().nullable().optional(),
  homeScore: z.number().int().nullable().optional(),
  winner: z.string().nullable().optional(),
  atsResult: z.enum(["favorite", "underdog", "push"]).nullable().optional(),
  isMoneyGame: z.boolean().optional(),
  pointValue: z.number().int().min(1).max(10).nullable().optional(),
  isWagerGame: z.boolean().optional(),
});
export type InsertGame = z.infer<typeof insertGameSchema>;

// ---------- Picks ----------
export interface Pick {
  id: number;
  gameId: number;
  userId: number;
  selectedTeam: string;
  isCorrect: boolean | null;
  pointsEarned: number | null; // can be negative for a lost Lock of the Week
  // Lock of the Week: at most one per member per week, only honored when the
  // week has lockOfWeekEnabled.
  isLock: boolean;
  // Points risked on a wager game (1-5). Null on every other pick; null on a
  // wager game counts as the minimum (`wagerOf` in shared/outcome.ts).
  wager?: number | null;
  submittedAt: string;
}

export const insertPickSchema = z.object({
  gameId: z.number().int(),
  userId: z.number().int(),
  selectedTeam: z.string().min(1),
  submittedAt: z.string().min(1),
});
export type InsertPick = z.infer<typeof insertPickSchema>;

// ---------- Player props (over/under picks, separate from game picks) ----------
export type PropSelection = "over" | "under";
export type PropResult = "pending" | "over" | "under" | "push";

export interface Prop {
  id: number;
  weekId: number;
  gameId: number | null; // the prop locks at this game's kickoff (capped by the week); see propLockMs
  playerName: string;
  team: string | null;
  statLabel: string; // e.g. "Passing Yards"
  line: number;
  points: number;
  sortOrder: number;
  actualValue: number | null;
  result: PropResult;
  source: string | null;
}

export const insertPropSchema = z.object({
  gameId: z.number().int().nullable().optional(),
  playerName: z.string().trim().min(1).max(100),
  team: z.string().trim().max(100).nullable().optional(),
  statLabel: z.string().trim().min(1).max(100),
  line: z.number().finite(),
  points: z.number().int().min(1).max(20).optional(),
  sortOrder: z.number().int().optional(),
  source: z.string().trim().max(300).nullable().optional(),
});
export type InsertProp = z.infer<typeof insertPropSchema> & { weekId: number };

export interface PropPick {
  id: number;
  propId: number;
  userId: number;
  selection: PropSelection;
  isCorrect: boolean | null;
  pointsEarned: number | null;
  submittedAt: string;
}

// ---------- Upset Picks (bonus weekly pick) ----------
export type UpsetResult = "pending" | "win" | "loss" | "push";

export interface UpsetPick {
  id: number;
  weekId: number;
  userId: number;
  gameId: number;
  underdogTeam: string;
  favoriteTeam: string;
  spread: number;
  result: UpsetResult;
  pointsEarned: number;
  submittedAt: string;
}

export const insertUpsetPickSchema = z.object({
  weekId: z.number().int(),
  userId: z.number().int(),
  gameId: z.number().int(),
  underdogTeam: z.string().min(1),
  favoriteTeam: z.string().min(1),
  spread: z.number(),
  submittedAt: z.string().min(1),
});
export type InsertUpsetPick = z.infer<typeof insertUpsetPickSchema>;

// ---------- Cristo-Ball (season-long preseason predictions, graded at season end) ----------
export const CRISTO_BALL_CATEGORIES = [
  { key: "sec", label: "2026 SEC Champion", points: 3, options: ["Alabama", "Georgia", "LSU", "Oklahoma", "Texas", "Someone Else"] },
  { key: "bigTen", label: "2026 Big Ten Champion", points: 3, options: ["Indiana", "Ohio State", "Oregon", "USC", "Washington", "Someone Else"] },
  { key: "acc", label: "2026 ACC Champion", points: 3, options: ["Clemson", "Florida State", "Louisville", "Miami", "SMU", "Someone Else"] },
  { key: "bigTwelve", label: "2026 Big 12 Champion", points: 3, options: ["Arizona State", "Baylor", "Kansas State", "Texas Tech", "Utah", "Someone Else"] },
  { key: "mac", label: "2026 MAC Champion", points: 3, options: ["Central Michigan", "Miami (OH)", "Ohio", "Toledo", "Western Michigan", "Someone Else"] },
  { key: "sunBelt", label: "2026 Sun Belt Champion", points: 3, options: ["Appalachian State", "Georgia Southern", "James Madison", "Marshall", "Troy", "Someone Else"] },
  { key: "aac", label: "2026 AAC Champion", points: 3, options: ["Army", "Memphis", "Navy", "Tulane", "UTSA", "Someone Else"] },
  { key: "mountainWest", label: "2026 Mountain West Champion", points: 3, options: ["Air Force", "Hawaii", "North Dakota State", "New Mexico", "UNLV", "Someone Else"] },
  { key: "cusa", label: "2026 CUSA Champion", points: 3, options: ["Delaware", "Jacksonville State", "Louisiana Tech", "Liberty", "Western Kentucky", "Someone Else"] },
] as const;
export type CristoBallCategoryKey = (typeof CRISTO_BALL_CATEGORIES)[number]["key"];

export const CRISTO_BALL_SEASON_QUESTIONS = [
  { key: "georgiaDrivingViolation", label: "Will a Georgia player have a mid-season driving violation or accident?", points: 1 },
  { key: "power4CoachFired", label: "Will a Power 4 coach be fired before November?", points: 1 },
  { key: "secCfpChampGame", label: "Will an SEC team make the CFP National Championship game?", points: 1 },
  { key: "kiffinTenWins", label: "Will Lane Kiffin lead LSU to 10+ wins in his first season?", points: 1 },
  { key: "lsuOleMissFight", label: "Will there be a fight during the LSU-Ole Miss game (players or coaches)?", points: 1 },
  { key: "uncWinningRecord", label: "Will Bill Belichick's UNC team finish with a winning record?", points: 1 },
  { key: "archManningHeisman", label: "Will Arch Manning finish as a Heisman finalist?", points: 1 },
  { key: "pac12Top25", label: "Will the relaunched Pac-12 have a team finish ranked in the AP Top 25?", points: 1 },
  { key: "top10sMissPlayoff", label: "Will at least 3 preseason AP Top 10 teams miss the playoff entirely?", points: 1 },
  { key: "mcafeeSuspended", label: "Will Pat McAfee get suspended from GameDay for at least one week?", points: 1 },
  { key: "nonQbHeisman", label: "Will a non-quarterback (RB, WR, or defensive player) win the Heisman Trophy?", points: 1 },
  { key: "rivalryCloseGame", label: "Will any of these rivalry games (Ohio State-Michigan, Texas-Oklahoma, Auburn-Alabama, Army-Navy) be decided by 3 points or less?", points: 1 },
  { key: "freshmanRbWrLeadsYards", label: "Will a true freshman running back or receiver lead a Power 4 team in yards from scrimmage?", points: 1 },
] as const;
export type CristoBallSeasonQuestionKey = (typeof CRISTO_BALL_SEASON_QUESTIONS)[number]["key"];

export const CRISTO_BALL_CHOICE_QUESTIONS = [
  {
    key: "firstArrestConference",
    label: "Which conference will have the first arrested player?",
    points: 1,
    options: ["SEC", "Big Ten", "ACC", "Big 12", "Other"],
  },
] as const;
export type CristoBallChoiceQuestionKey = (typeof CRISTO_BALL_CHOICE_QUESTIONS)[number]["key"];

export const CRISTO_BALL_WIN_TOTALS = [
  { key: "oklahoma", team: "Oklahoma", line: 8.5, points: 1 },
  { key: "southCarolina", team: "South Carolina", line: 6.5, points: 1 },
  { key: "texas", team: "Texas", line: 9.5, points: 1 },
  { key: "maryland", team: "Maryland", line: 5.5, points: 1 },
  { key: "indiana", team: "Indiana", line: 10.5, points: 1 },
  { key: "ncState", team: "NC State", line: 7.5, points: 1 },
  { key: "virginiaTech", team: "Virginia Tech", line: 7.5, points: 1 },
  { key: "westVirginia", team: "West Virginia", line: 7.5, points: 1 },
  { key: "army", team: "Army", line: 7.5, points: 1 },
  { key: "navy", team: "Navy", line: 8.5, points: 1 },
  { key: "airForce", team: "Air Force", line: 7.5, points: 1 },
  { key: "notreDame", team: "Notre Dame", line: 10.5, points: 1 },
] as const;
export type CristoBallWinTotalKey = (typeof CRISTO_BALL_WIN_TOTALS)[number]["key"];
export type CristoBallWinTotalPick = "over" | "under";

export const CRISTO_BALL_NATIONAL_CHAMP_POINTS = 5;
export const CRISTO_BALL_PLAYOFF_TEAM_COUNT = 4;
export const CRISTO_BALL_PLAYOFF_TEAM_POINTS = 2;
export const CRISTO_BALL_HEISMAN_POINTS = 3;

export interface CristoBallPointsBreakdown {
  conferencePoints: Record<string, number>;
  seasonAnswerPoints: Record<string, number>;
  choicePoints: Record<string, number>;
  winTotalPoints: Record<string, number>;
  nationalChampPoints: number;
  playoffPoints: number;
  heismanPoints: number;
}

export interface CristoBallEntry {
  id: number;
  userId: number;
  seasonYear: number;
  picks: Partial<Record<CristoBallCategoryKey, string>>;
  seasonAnswers: Partial<Record<CristoBallSeasonQuestionKey, boolean | null>>;
  choicePicks: Partial<Record<CristoBallChoiceQuestionKey, string>>;
  winTotalPicks: Partial<Record<CristoBallWinTotalKey, CristoBallWinTotalPick>>;
  nationalChampPick: string | null;
  playoffPicks: string[];
  heismanPick: string | null;
  pointsEarned: number | null;
  pointsBreakdown: CristoBallPointsBreakdown | null;
  submittedAt: string;
  updatedAt: string;
}

export const insertCristoBallEntrySchema = z.object({
  seasonYear: z.number().int(),
  picks: z.record(z.string(), z.string()).optional(),
  seasonAnswers: z.record(z.string(), z.boolean().nullable()).optional(),
  choicePicks: z.record(z.string(), z.string()).optional(),
  winTotalPicks: z.record(z.string(), z.enum(["over", "under"])).optional(),
  nationalChampPick: z.string().nullable().optional(),
  playoffPicks: z.array(z.string()).max(CRISTO_BALL_PLAYOFF_TEAM_COUNT).optional(),
  heismanPick: z.string().nullable().optional(),
});
export type InsertCristoBallEntry = z.infer<typeof insertCristoBallEntrySchema>;

export interface CristoBallResults {
  id: number;
  seasonYear: number;
  actualPicks: Partial<Record<CristoBallCategoryKey, string>>;
  actualSeasonAnswers: Partial<Record<CristoBallSeasonQuestionKey, boolean | null>>;
  actualChoicePicks: Partial<Record<CristoBallChoiceQuestionKey, string>>;
  actualWinTotals: Partial<Record<CristoBallWinTotalKey, number>>;
  actualNationalChamp: string | null;
  actualPlayoffTeams: string[];
  actualHeisman: string | null;
  gradedAt: string | null;
  // Explicit admin-configured entry lock deadline for this season. When set,
  // this takes priority over the legacy fallback (the earliest weekly pick
  // deadline in the season) so Cristo-Ball can be opened/closed independently
  // of any week's picks. Null means "use the legacy fallback".
  lockDeadline: string | null;
}

// Dedicated schema for admin-editing just the Cristo-Ball lock deadline,
// independent of submitting actual results.
export const insertCristoBallLockDeadlineSchema = z.object({
  lockDeadline: z.string().nullable(),
});
export type InsertCristoBallLockDeadline = z.infer<typeof insertCristoBallLockDeadlineSchema>;

export const insertCristoBallResultsSchema = z.object({
  seasonYear: z.number().int(),
  actualPicks: z.record(z.string(), z.string().nullable()).optional(),
  actualSeasonAnswers: z.record(z.string(), z.boolean().nullable()).optional(),
  actualChoicePicks: z.record(z.string(), z.string().nullable()).optional(),
  actualWinTotals: z.record(z.string(), z.number().nullable()).optional(),
  actualNationalChamp: z.string().nullable().optional(),
  actualPlayoffTeams: z.array(z.string()).max(CRISTO_BALL_PLAYOFF_TEAM_COUNT).optional(),
  actualHeisman: z.string().nullable().optional(),
});
export type InsertCristoBallResults = z.infer<typeof insertCristoBallResultsSchema>;

// ---------- Live scores (in-memory from ESPN, never stored) ----------
export interface LiveScore {
  state: "in" | "post";
  awayScore: number;
  homeScore: number;
  detail: string; // e.g. "3rd 4:12", "Halftime", "Final"
}

export interface LiveScoresResponse {
  scores: Record<number, LiveScore>; // keyed by game id
  fetchedAt: string;
}

// ---------- Season stats (computed from graded picks) ----------
export interface PickRecord {
  wins: number;
  losses: number;
  pushes: number;
}

export interface MemberWeekStat {
  weekId: number;
  points: number;
  weekRank: number; // ties share a rank
  seasonRank: number; // rank on cumulative weekly points through this week
}

export interface MemberSeasonStats {
  userId: number;
  name: string;
  rank: number;
  totalPoints: number;
  overall: PickRecord;
  ats: PickRecord;
  su: PickRecord;
  money: PickRecord;
  lock: PickRecord; // Lock of the Week record (only weeks with the feature on)
  upsets: PickRecord & { points: number };
  props: PickRecord & { points: number }; // player prop record and points
  weeks: MemberWeekStat[];
  weeklyWins: number; // outright top score
  weeklyPushes: number; // tied for top score
  bestWeek: { weekId: number; points: number } | null;
  longestStreak: number; // consecutive correct picks, in kickoff order
  currentStreak: number; // positive = correct in a row, negative = misses in a row
}

export interface SeasonStatsResponse {
  weeks: { id: number; label: string; weekNumber: number; leagueAverage: number }[];
  members: MemberSeasonStats[];
}

// ---------- Team logos (from ESPN, in memory only) ----------
export interface TeamInfo {
  logo: string | null;
  logoDark: string | null;
  abbreviation: string | null;
}

// ---------- League split on games that have kicked off ----------
export interface ConsensusResponse {
  // keyed by game id; only games that have kicked off
  games: Record<number, { awayCount: number; homeCount: number; totalPicks: number }>;
}

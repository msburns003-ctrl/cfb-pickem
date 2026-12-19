import type {
  User,
  InsertUser,
  Week,
  InsertWeek,
  Game,
  InsertGame,
  Pick,
  InsertPick,
  UpsetPick,
  InsertUpsetPick,
  Prop,
  InsertProp,
  PropPick,
  CristoBallEntry,
  InsertCristoBallEntry,
  CristoBallResults,
  InsertCristoBallResults,
  PlayoffPotEntry,
} from "@shared/schema";
import type {
  HistoricalSeason,
  HistoricalPlayer,
  PlayerAlias,
  HistoricalResult,
  HistoricalWeeklyScore,
} from "@shared/history";
import { playoffExtraAmount } from "@shared/playoff";
import supabase from "./supabase";

// ---------- camelCase <-> snake_case mapping helpers ----------

function toSnakeCase(str: string): string {
  return str.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function toCamelCase(str: string): string {
  return str.replace(/_([a-z])/g, (_, letter) => letter.toUpperCase());
}

function rowToCamel<T>(row: Record<string, any> | null): T | undefined {
  if (!row) return undefined;
  const result: Record<string, any> = {};
  for (const key of Object.keys(row)) {
    result[toCamelCase(key)] = row[key];
  }
  return result as T;
}

function rowsToCamel<T>(rows: Record<string, any>[] | null): T[] {
  if (!rows) return [];
  return rows.map((r) => rowToCamel<T>(r)!);
}

function objectToSnake(obj: Record<string, any>): Record<string, any> {
  const result: Record<string, any> = {};
  for (const key of Object.keys(obj)) {
    if (obj[key] !== undefined) {
      result[toSnakeCase(key)] = obj[key];
    }
  }
  return result;
}

function assertNoError(error: any, context: string) {
  if (error) {
    // Postgrest errors carry message/details/hint/code; network-level errors
    // sometimes arrive as a bare object without `.message`. Surface whatever
    // is actually present instead of letting a missing `.message` render as
    // the literal string "undefined" with no way to diagnose the failure.
    const parts = [error.message, error.details, error.hint, error.code].filter(
      (v) => v !== undefined && v !== null && v !== "",
    );
    const detail = parts.length > 0 ? parts.join(" | ") : JSON.stringify(error);
    throw new Error(`Supabase error in ${context}: ${detail}`);
  }
}

function chunk<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
}

// The history tables come from a hand-run migration. Until it has been run
// they don't exist, and the History tab should say "not available yet"
// instead of failing.
function isMissingTable(error: any): boolean {
  if (!error) return false;
  if (error.code === "42P01" || error.code === "PGRST205" || error.code === "PGRST200") return true;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  return /relation .* does not exist|schema cache|could not find the table/i.test(text);
}

// A hand-run ALTER may not have been applied yet. Reads treat a missing
// extra_amount as $0; writes that need the column answer 503.
function isMissingColumn(error: any): boolean {
  if (!error) return false;
  if (error.code === "42703" || error.code === "PGRST204") return true;
  const text = `${error.message ?? ""} ${error.details ?? ""}`;
  return /column .* does not exist|could not find the .* column/i.test(text);
}

function playoffPotSetupError(kind: "table" | "extra"): Error {
  const err = new Error(
    kind === "extra"
      ? "Playoff pot extras aren't set up yet. Run supabase_migration_playoff_extra.sql in the Supabase SQL editor."
      : "Playoff pot isn't set up yet. Run supabase_migration_playoff.sql in the Supabase SQL editor.",
  );
  (err as Error & { status: number }).status = 503;
  return err;
}

function normalizePlayoffPotEntry(entry: PlayoffPotEntry): PlayoffPotEntry {
  return { ...entry, extraAmount: playoffExtraAmount(entry.extraAmount) };
}

export interface IStorage {
  // users
  getUser(id: number): Promise<User | undefined>;
  getUserByEmail(email: string): Promise<User | undefined>;
  getUserByToken(token: string): Promise<User | undefined>;
  createUser(user: InsertUser): Promise<User>;
  listUsers(): Promise<User[]>;
  updateUser(id: number, fields: Partial<User>): Promise<User | undefined>;
  deleteUser(id: number): Promise<void>;

  // weeks
  listWeeks(): Promise<Week[]>;
  getWeek(id: number): Promise<Week | undefined>;
  createWeek(week: InsertWeek): Promise<Week>;
  updateWeek(id: number, fields: Partial<Week>): Promise<Week | undefined>;
  deleteWeek(id: number): Promise<void>;

  // playoff side pot (empty when the table doesn't exist yet)
  listPlayoffPotEntries(seasonYear: number): Promise<PlayoffPotEntry[]>;
  setPlayoffPotPaid(userId: number, seasonYear: number, paid: boolean): Promise<PlayoffPotEntry>;
  setPlayoffPotExtra(userId: number, seasonYear: number, extraAmount: number): Promise<PlayoffPotEntry>;

  // games
  listGamesByWeek(weekId: number): Promise<Game[]>;
  getGame(id: number): Promise<Game | undefined>;
  createGame(game: InsertGame): Promise<Game>;
  createGames(games: InsertGame[]): Promise<Game[]>;
  updateGame(id: number, fields: Partial<Game>): Promise<Game | undefined>;
  batchUpdateGames(updates: Array<{ id: number } & Partial<Game>>): Promise<void>;
  deleteGame(id: number): Promise<void>;

  // picks
  listPicksByWeek(weekId: number): Promise<Pick[]>;
  listPicksByUser(userId: number, weekId: number): Promise<Pick[]>;
  getPick(gameId: number, userId: number): Promise<Pick | undefined>;
  upsertPick(pick: InsertPick): Promise<Pick>;
  setPickWager(gameId: number, userId: number, wager: number): Promise<Pick | undefined>;
  updatePick(id: number, fields: Partial<Pick>): Promise<Pick | undefined>;
  setPickLock(weekId: number, userId: number, gameId: number | null): Promise<void>;
  batchUpdatePicks(updates: Array<{ id: number } & Partial<Pick>>): Promise<void>;

  // upset picks
  getUpsetPick(weekId: number, userId: number): Promise<UpsetPick | undefined>;
  listUpsetPicksByWeek(weekId: number): Promise<UpsetPick[]>;
  upsertUpsetPick(pick: InsertUpsetPick): Promise<UpsetPick>;
  updateUpsetPick(id: number, fields: Partial<UpsetPick>): Promise<UpsetPick | undefined>;
  batchUpdateUpsetPicks(updates: Array<{ id: number } & Partial<UpsetPick>>): Promise<void>;

  // player props
  listPropsByWeek(weekId: number): Promise<Prop[]>;
  getProp(id: number): Promise<Prop | undefined>;
  createProp(prop: InsertProp): Promise<Prop>;
  updateProp(id: number, fields: Partial<Prop>): Promise<Prop | undefined>;
  deleteProp(id: number): Promise<void>;
  listPropPicksByWeek(weekId: number): Promise<PropPick[]>;
  listPropPicksByProp(propId: number): Promise<PropPick[]>;
  upsertPropPick(pick: { propId: number; userId: number; selection: "over" | "under"; submittedAt: string }): Promise<PropPick>;
  batchUpdatePropPicks(updates: Array<{ id: number } & Partial<PropPick>>): Promise<void>;

  // cristo-ball
  getCristoBallEntry(userId: number, seasonYear: number): Promise<CristoBallEntry | undefined>;
  listCristoBallEntries(seasonYear: number): Promise<CristoBallEntry[]>;
  upsertCristoBallEntry(entry: InsertCristoBallEntry & { userId: number }): Promise<CristoBallEntry>;
  updateCristoBallEntry(id: number, fields: Partial<CristoBallEntry>): Promise<CristoBallEntry | undefined>;
  getCristoBallResults(seasonYear: number): Promise<CristoBallResults | undefined>;
  upsertCristoBallResults(results: InsertCristoBallResults): Promise<CristoBallResults>;
  markCristoBallGraded(seasonYear: number, gradedAt: string): Promise<CristoBallResults>;
  setCristoBallLockDeadline(seasonYear: number, lockDeadline: string | null): Promise<CristoBallResults>;

  // history (read-only; empty when the tables don't exist yet)
  listHistoricalSeasons(): Promise<HistoricalSeason[]>;
  listHistoricalPlayers(): Promise<HistoricalPlayer[]>;
  listPlayerAliases(): Promise<PlayerAlias[]>;
  listHistoricalResults(): Promise<HistoricalResult[]>;
  listHistoricalWeeklyScores(): Promise<HistoricalWeeklyScore[]>;
}

export class DatabaseStorage implements IStorage {
  // ---------- users ----------
  async getUser(id: number): Promise<User | undefined> {
    const { data, error } = await supabase.from("users").select("*").eq("id", id).maybeSingle();
    assertNoError(error, "getUser");
    return rowToCamel<User>(data);
  }
  async getUserByEmail(email: string): Promise<User | undefined> {
    const { data, error } = await supabase
      .from("users")
      .select("*")
      .eq("email", email.toLowerCase().trim())
      .maybeSingle();
    assertNoError(error, "getUserByEmail");
    return rowToCamel<User>(data);
  }
  async getUserByToken(token: string): Promise<User | undefined> {
    const { data, error } = await supabase
      .from("users")
      .select("*")
      .eq("auth_token", token)
      .maybeSingle();
    assertNoError(error, "getUserByToken");
    return rowToCamel<User>(data);
  }
  async createUser(user: InsertUser): Promise<User> {
    const payload = objectToSnake({ ...user, email: user.email.toLowerCase().trim() });
    const { data, error } = await supabase.from("users").insert(payload).select().single();
    assertNoError(error, "createUser");
    return rowToCamel<User>(data)!;
  }
  async listUsers(): Promise<User[]> {
    const { data, error } = await supabase.from("users").select("*").order("name", { ascending: true });
    assertNoError(error, "listUsers");
    return rowsToCamel<User>(data);
  }
  async updateUser(id: number, fields: Partial<User>): Promise<User | undefined> {
    const payload = objectToSnake(fields);
    const { data, error } = await supabase.from("users").update(payload).eq("id", id).select().maybeSingle();
    assertNoError(error, "updateUser");
    return rowToCamel<User>(data);
  }
  async deleteUser(id: number): Promise<void> {
    const { error } = await supabase.from("users").delete().eq("id", id);
    assertNoError(error, "deleteUser");
  }

  // ---------- weeks ----------
  async listWeeks(): Promise<Week[]> {
    const { data, error } = await supabase
      .from("weeks")
      .select("*")
      .order("season_year", { ascending: false })
      .order("week_number", { ascending: false });
    assertNoError(error, "listWeeks");
    return rowsToCamel<Week>(data);
  }
  async getWeek(id: number): Promise<Week | undefined> {
    const { data, error } = await supabase.from("weeks").select("*").eq("id", id).maybeSingle();
    assertNoError(error, "getWeek");
    return rowToCamel<Week>(data);
  }
  async createWeek(week: InsertWeek): Promise<Week> {
    const payload = objectToSnake(week);
    const { data, error } = await supabase.from("weeks").insert(payload).select().single();
    assertNoError(error, "createWeek");
    return rowToCamel<Week>(data)!;
  }
  async updateWeek(id: number, fields: Partial<Week>): Promise<Week | undefined> {
    const payload = objectToSnake(fields);
    const { data, error } = await supabase.from("weeks").update(payload).eq("id", id).select().maybeSingle();
    assertNoError(error, "updateWeek");
    return rowToCamel<Week>(data);
  }
  async listPlayoffPotEntries(seasonYear: number): Promise<PlayoffPotEntry[]> {
    const { data, error } = await supabase.from("playoff_pot_entries").select("*").eq("season_year", seasonYear);
    if (isMissingTable(error)) return [];
    assertNoError(error, "listPlayoffPotEntries");
    return rowsToCamel<PlayoffPotEntry>(data).map(normalizePlayoffPotEntry);
  }
  async setPlayoffPotPaid(userId: number, seasonYear: number, paid: boolean): Promise<PlayoffPotEntry> {
    const { data, error } = await supabase
      .from("playoff_pot_entries")
      .upsert(objectToSnake({ userId, seasonYear, paid }), { onConflict: "season_year,user_id" })
      .select()
      .single();
    if (isMissingTable(error)) throw playoffPotSetupError("table");
    assertNoError(error, "setPlayoffPotPaid");
    return normalizePlayoffPotEntry(rowToCamel<PlayoffPotEntry>(data)!);
  }
  async setPlayoffPotExtra(userId: number, seasonYear: number, extraAmount: number): Promise<PlayoffPotEntry> {
    const { data, error } = await supabase
      .from("playoff_pot_entries")
      .upsert(objectToSnake({ userId, seasonYear, extraAmount }), { onConflict: "season_year,user_id" })
      .select()
      .single();
    if (isMissingTable(error)) throw playoffPotSetupError("table");
    if (isMissingColumn(error)) throw playoffPotSetupError("extra");
    assertNoError(error, "setPlayoffPotExtra");
    return normalizePlayoffPotEntry(rowToCamel<PlayoffPotEntry>(data)!);
  }
  async deleteWeek(id: number): Promise<void> {
    // Cascade manually: picks reference games (not weeks directly), so resolve
    // this week's game IDs first, then delete picks -> upset_picks -> games -> week.
    const gameIds = await this.gameIdsForWeek(id);
    const props = await this.listPropsByWeek(id);
    if (props.length > 0) {
      const { error: propPicksError } = await supabase.from("prop_picks").delete().in("prop_id", props.map((p) => p.id));
      assertNoError(propPicksError, "deleteWeek(prop_picks)");
      const { error: propsError } = await supabase.from("props").delete().eq("week_id", id);
      assertNoError(propsError, "deleteWeek(props)");
    }
    if (gameIds.length > 0) {
      const { error: picksError } = await supabase.from("picks").delete().in("game_id", gameIds);
      assertNoError(picksError, "deleteWeek(picks)");
    }
    const { error: upsetError } = await supabase.from("upset_picks").delete().eq("week_id", id);
    assertNoError(upsetError, "deleteWeek(upset_picks)");
    const { error: gamesError } = await supabase.from("games").delete().eq("week_id", id);
    assertNoError(gamesError, "deleteWeek(games)");
    const { error: weekError } = await supabase.from("weeks").delete().eq("id", id);
    assertNoError(weekError, "deleteWeek(week)");
  }

  // ---------- games ----------
  async listGamesByWeek(weekId: number): Promise<Game[]> {
    const { data, error } = await supabase
      .from("games")
      .select("*")
      .eq("week_id", weekId)
      // Kickoff time first; sort_order (ESPN import order) only breaks ties.
      .order("kickoff", { ascending: true })
      .order("sort_order", { ascending: true });
    assertNoError(error, "listGamesByWeek");
    return rowsToCamel<Game>(data);
  }
  async getGame(id: number): Promise<Game | undefined> {
    const { data, error } = await supabase.from("games").select("*").eq("id", id).maybeSingle();
    assertNoError(error, "getGame");
    return rowToCamel<Game>(data);
  }
  async createGame(game: InsertGame): Promise<Game> {
    const payload = objectToSnake(game);
    const { data, error } = await supabase.from("games").insert(payload).select().single();
    assertNoError(error, "createGame");
    return rowToCamel<Game>(data)!;
  }
  async createGames(gameList: InsertGame[]): Promise<Game[]> {
    if (gameList.length === 0) return [];
    const payload = gameList.map((g) => objectToSnake(g));
    const { data, error } = await supabase.from("games").insert(payload).select();
    assertNoError(error, "createGames");
    return rowsToCamel<Game>(data);
  }
  async updateGame(id: number, fields: Partial<Game>): Promise<Game | undefined> {
    const payload = objectToSnake(fields);
    const { data, error } = await supabase.from("games").update(payload).eq("id", id).select().maybeSingle();
    assertNoError(error, "updateGame");
    return rowToCamel<Game>(data);
  }
  /**
   * Updates many games in a handful of round-trips instead of one request per
   * row. Supabase's bulk `upsert` is implemented as `INSERT ... ON CONFLICT
   * DO UPDATE`, and Postgres validates NOT NULL constraints on the proposed
   * row before it even checks for a conflict — so upserting a bare `{id,
   * ...changedFields}` row fails with a not-null violation on every column
   * that was left out, even though the row already exists. To upsert safely
   * with a genuinely partial update, each chunk first re-fetches the current
   * rows for the ids in play and merges the requested changes on top before
   * sending the upsert, so every row in the payload is always complete.
   */
  async batchUpdateGames(updates: Array<{ id: number } & Partial<Game>>): Promise<void> {
    if (updates.length === 0) return;
    for (const group of chunk(updates, 200)) {
      const ids = group.map((u) => u.id);
      const { data: existingRows, error: fetchError } = await supabase.from("games").select("*").in("id", ids);
      assertNoError(fetchError, "batchUpdateGames(fetch existing)");
      const existingById = new Map(rowsToCamel<Game>(existingRows).map((g) => [g.id, g]));
      const payload = group.map((u) => {
        const existing = existingById.get(u.id);
        if (!existing) throw new Error(`batchUpdateGames: game id ${u.id} not found`);
        return objectToSnake({ ...existing, ...u });
      });
      const { error } = await supabase.from("games").upsert(payload, { onConflict: "id" });
      assertNoError(error, "batchUpdateGames");
    }
  }
  async deleteGame(id: number): Promise<void> {
    // A prop's game is display context only: detach it rather than block the delete.
    const { error: detachError } = await supabase.from("props").update({ game_id: null }).eq("game_id", id);
    assertNoError(detachError, "deleteGame(detach props)");
    const { error } = await supabase.from("games").delete().eq("id", id);
    assertNoError(error, "deleteGame");
  }

  // ---------- picks ----------
  async listPicksByWeek(weekId: number): Promise<Pick[]> {
    const gameIds = await this.gameIdsForWeek(weekId);
    if (gameIds.length === 0) return [];
    const { data, error } = await supabase.from("picks").select("*").in("game_id", gameIds);
    assertNoError(error, "listPicksByWeek");
    return rowsToCamel<Pick>(data);
  }
  async listPicksByUser(userId: number, weekId: number): Promise<Pick[]> {
    const gameIds = await this.gameIdsForWeek(weekId);
    if (gameIds.length === 0) return [];
    const { data, error } = await supabase
      .from("picks")
      .select("*")
      .eq("user_id", userId)
      .in("game_id", gameIds);
    assertNoError(error, "listPicksByUser");
    return rowsToCamel<Pick>(data);
  }
  async getPick(gameId: number, userId: number): Promise<Pick | undefined> {
    const { data, error } = await supabase
      .from("picks")
      .select("*")
      .eq("game_id", gameId)
      .eq("user_id", userId)
      .maybeSingle();
    assertNoError(error, "getPick");
    return rowToCamel<Pick>(data);
  }
  async upsertPick(pick: InsertPick): Promise<Pick> {
    // Single atomic INSERT ... ON CONFLICT, so two saves for the same game
    // arriving together (two tabs, a retry) can't race into a unique
    // violation. Only these columns are written, so grading fields survive.
    const { data, error } = await supabase
      .from("picks")
      .upsert(objectToSnake(pick), { onConflict: "game_id,user_id" })
      .select()
      .single();
    assertNoError(error, "upsertPick");
    return rowToCamel<Pick>(data)!;
  }
  /**
   * Sets the wager on a member's existing pick for a wager game, in one
   * request. Returns undefined when they have no pick on that game yet.
   */
  async setPickWager(gameId: number, userId: number, wager: number): Promise<Pick | undefined> {
    const { data, error } = await supabase
      .from("picks")
      .update({ wager })
      .eq("game_id", gameId)
      .eq("user_id", userId)
      .select()
      .maybeSingle();
    assertNoError(error, "setPickWager");
    return rowToCamel<Pick>(data);
  }
  async updatePick(id: number, fields: Partial<Pick>): Promise<Pick | undefined> {
    const payload = objectToSnake(fields);
    const { data, error } = await supabase.from("picks").update(payload).eq("id", id).select().maybeSingle();
    assertNoError(error, "updatePick");
    return rowToCamel<Pick>(data);
  }
  /**
   * Makes `gameId` this member's Lock of the Week (or clears their lock when
   * null), so at most one pick per member per week is flagged. The old lock is
   * cleared first: if the second write fails the member is left with no lock
   * (and can retry) rather than two.
   */
  async setPickLock(weekId: number, userId: number, gameId: number | null): Promise<void> {
    const gameIds = await this.gameIdsForWeek(weekId);
    if (gameIds.length === 0) return;
    const { error: clearError } = await supabase
      .from("picks")
      .update({ is_lock: false })
      .eq("user_id", userId)
      .in("game_id", gameIds)
      .eq("is_lock", true);
    assertNoError(clearError, "setPickLock(clear)");
    if (gameId == null) return;
    const { error } = await supabase.from("picks").update({ is_lock: true }).eq("user_id", userId).eq("game_id", gameId);
    assertNoError(error, "setPickLock(set)");
  }
  /**
   * Updates many picks in as few round-trips as possible: each chunk is sent
   * as a single upsert request (matched on the existing primary key, so it
   * behaves as a bulk UPDATE, not an insert) instead of one request per row.
   * Used by grading so a whole week's worth of picks can be scored in a
   * handful of database calls rather than hundreds of sequential ones.
   */
  async batchUpdatePicks(updates: Array<{ id: number } & Partial<Pick>>): Promise<void> {
    if (updates.length === 0) return;
    for (const group of chunk(updates, 200)) {
      const ids = group.map((u) => u.id);
      const { data: existingRows, error: fetchError } = await supabase.from("picks").select("*").in("id", ids);
      assertNoError(fetchError, "batchUpdatePicks(fetch existing)");
      const existingById = new Map(rowsToCamel<Pick>(existingRows).map((p) => [p.id, p]));
      const payload = group.map((u) => {
        const existing = existingById.get(u.id);
        if (!existing) throw new Error(`batchUpdatePicks: pick id ${u.id} not found`);
        return objectToSnake({ ...existing, ...u });
      });
      const { error } = await supabase.from("picks").upsert(payload, { onConflict: "id" });
      assertNoError(error, "batchUpdatePicks");
    }
  }

  // ---------- upset picks ----------
  async getUpsetPick(weekId: number, userId: number): Promise<UpsetPick | undefined> {
    const { data, error } = await supabase
      .from("upset_picks")
      .select("*")
      .eq("week_id", weekId)
      .eq("user_id", userId)
      .maybeSingle();
    assertNoError(error, "getUpsetPick");
    return rowToCamel<UpsetPick>(data);
  }
  async listUpsetPicksByWeek(weekId: number): Promise<UpsetPick[]> {
    const { data, error } = await supabase.from("upset_picks").select("*").eq("week_id", weekId);
    assertNoError(error, "listUpsetPicksByWeek");
    return rowsToCamel<UpsetPick>(data);
  }
  async upsertUpsetPick(pick: InsertUpsetPick): Promise<UpsetPick> {
    const existing = await this.getUpsetPick(pick.weekId, pick.userId);
    if (existing) {
      const { data, error } = await supabase
        .from("upset_picks")
        .update({
          game_id: pick.gameId,
          underdog_team: pick.underdogTeam,
          favorite_team: pick.favoriteTeam,
          spread: pick.spread,
          submitted_at: pick.submittedAt,
        })
        .eq("id", existing.id)
        .select()
        .single();
      assertNoError(error, "upsertUpsetPick(update)");
      return rowToCamel<UpsetPick>(data)!;
    }
    const payload = objectToSnake(pick);
    const { data, error } = await supabase.from("upset_picks").insert(payload).select().single();
    assertNoError(error, "upsertUpsetPick(insert)");
    return rowToCamel<UpsetPick>(data)!;
  }
  async updateUpsetPick(id: number, fields: Partial<UpsetPick>): Promise<UpsetPick | undefined> {
    const payload = objectToSnake(fields);
    const { data, error } = await supabase
      .from("upset_picks")
      .update(payload)
      .eq("id", id)
      .select()
      .maybeSingle();
    assertNoError(error, "updateUpsetPick");
    return rowToCamel<UpsetPick>(data);
  }
  async batchUpdateUpsetPicks(updates: Array<{ id: number } & Partial<UpsetPick>>): Promise<void> {
    if (updates.length === 0) return;
    for (const group of chunk(updates, 200)) {
      const ids = group.map((u) => u.id);
      const { data: existingRows, error: fetchError } = await supabase.from("upset_picks").select("*").in("id", ids);
      assertNoError(fetchError, "batchUpdateUpsetPicks(fetch existing)");
      const existingById = new Map(rowsToCamel<UpsetPick>(existingRows).map((p) => [p.id, p]));
      const payload = group.map((u) => {
        const existing = existingById.get(u.id);
        if (!existing) throw new Error(`batchUpdateUpsetPicks: upset pick id ${u.id} not found`);
        return objectToSnake({ ...existing, ...u });
      });
      const { error } = await supabase.from("upset_picks").upsert(payload, { onConflict: "id" });
      assertNoError(error, "batchUpdateUpsetPicks");
    }
  }

  // ---------- player props ----------
  async listPropsByWeek(weekId: number): Promise<Prop[]> {
    const { data, error } = await supabase
      .from("props")
      .select("*")
      .eq("week_id", weekId)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true });
    assertNoError(error, "listPropsByWeek");
    return rowsToCamel<Prop>(data);
  }
  async getProp(id: number): Promise<Prop | undefined> {
    const { data, error } = await supabase.from("props").select("*").eq("id", id).maybeSingle();
    assertNoError(error, "getProp");
    return rowToCamel<Prop>(data);
  }
  async createProp(prop: InsertProp): Promise<Prop> {
    const { data, error } = await supabase.from("props").insert(objectToSnake(prop)).select().single();
    assertNoError(error, "createProp");
    return rowToCamel<Prop>(data)!;
  }
  async updateProp(id: number, fields: Partial<Prop>): Promise<Prop | undefined> {
    const { data, error } = await supabase.from("props").update(objectToSnake(fields)).eq("id", id).select().maybeSingle();
    assertNoError(error, "updateProp");
    return rowToCamel<Prop>(data);
  }
  async deleteProp(id: number): Promise<void> {
    const { error } = await supabase.from("props").delete().eq("id", id);
    assertNoError(error, "deleteProp");
  }
  async listPropPicksByWeek(weekId: number): Promise<PropPick[]> {
    const props = await this.listPropsByWeek(weekId);
    if (props.length === 0) return [];
    const { data, error } = await supabase.from("prop_picks").select("*").in("prop_id", props.map((p) => p.id));
    assertNoError(error, "listPropPicksByWeek");
    return rowsToCamel<PropPick>(data);
  }
  async listPropPicksByProp(propId: number): Promise<PropPick[]> {
    const { data, error } = await supabase.from("prop_picks").select("*").eq("prop_id", propId);
    assertNoError(error, "listPropPicksByProp");
    return rowsToCamel<PropPick>(data);
  }
  async upsertPropPick(pick: { propId: number; userId: number; selection: "over" | "under"; submittedAt: string }): Promise<PropPick> {
    // Atomic insert-or-update on (prop_id, user_id); grading columns are not written.
    const { data, error } = await supabase
      .from("prop_picks")
      .upsert(objectToSnake(pick), { onConflict: "prop_id,user_id" })
      .select()
      .single();
    assertNoError(error, "upsertPropPick");
    return rowToCamel<PropPick>(data)!;
  }
  async batchUpdatePropPicks(updates: Array<{ id: number } & Partial<PropPick>>): Promise<void> {
    if (updates.length === 0) return;
    for (const group of chunk(updates, 200)) {
      const { data: existingRows, error: fetchError } = await supabase.from("prop_picks").select("*").in("id", group.map((u) => u.id));
      assertNoError(fetchError, "batchUpdatePropPicks(fetch existing)");
      const existingById = new Map(rowsToCamel<PropPick>(existingRows).map((p) => [p.id, p]));
      const payload = group.map((u) => {
        const existing = existingById.get(u.id);
        if (!existing) throw new Error(`batchUpdatePropPicks: prop pick id ${u.id} not found`);
        return objectToSnake({ ...existing, ...u });
      });
      const { error } = await supabase.from("prop_picks").upsert(payload, { onConflict: "id" });
      assertNoError(error, "batchUpdatePropPicks");
    }
  }

  // ---------- cristo-ball ----------
  async getCristoBallEntry(userId: number, seasonYear: number): Promise<CristoBallEntry | undefined> {
    const { data, error } = await supabase
      .from("cristo_ball_entries")
      .select("*")
      .eq("user_id", userId)
      .eq("season_year", seasonYear)
      .maybeSingle();
    assertNoError(error, "getCristoBallEntry");
    return rowToCamel<CristoBallEntry>(data);
  }
  async listCristoBallEntries(seasonYear: number): Promise<CristoBallEntry[]> {
    const { data, error } = await supabase
      .from("cristo_ball_entries")
      .select("*")
      .eq("season_year", seasonYear);
    assertNoError(error, "listCristoBallEntries");
    return rowsToCamel<CristoBallEntry>(data);
  }
  async upsertCristoBallEntry(entry: InsertCristoBallEntry & { userId: number }): Promise<CristoBallEntry> {
    const existing = await this.getCristoBallEntry(entry.userId, entry.seasonYear);
    const now = new Date().toISOString();
    if (existing) {
      const payload = objectToSnake({
        picks: entry.picks ?? existing.picks,
        seasonAnswers: entry.seasonAnswers ?? existing.seasonAnswers,
        choicePicks: entry.choicePicks ?? existing.choicePicks,
        winTotalPicks: entry.winTotalPicks ?? existing.winTotalPicks,
        nationalChampPick: entry.nationalChampPick ?? existing.nationalChampPick,
        playoffPicks: entry.playoffPicks ?? existing.playoffPicks,
        heismanPick: entry.heismanPick ?? existing.heismanPick,
        updatedAt: now,
      });
      const { data, error } = await supabase
        .from("cristo_ball_entries")
        .update(payload)
        .eq("id", existing.id)
        .select()
        .single();
      assertNoError(error, "upsertCristoBallEntry(update)");
      return rowToCamel<CristoBallEntry>(data)!;
    }
    const payload = objectToSnake({
      userId: entry.userId,
      seasonYear: entry.seasonYear,
      picks: entry.picks ?? {},
      seasonAnswers: entry.seasonAnswers ?? {},
      choicePicks: entry.choicePicks ?? {},
      winTotalPicks: entry.winTotalPicks ?? {},
      nationalChampPick: entry.nationalChampPick ?? null,
      playoffPicks: entry.playoffPicks ?? [],
      heismanPick: entry.heismanPick ?? null,
      submittedAt: now,
      updatedAt: now,
    });
    const { data, error } = await supabase.from("cristo_ball_entries").insert(payload).select().single();
    assertNoError(error, "upsertCristoBallEntry(insert)");
    return rowToCamel<CristoBallEntry>(data)!;
  }
  async updateCristoBallEntry(id: number, fields: Partial<CristoBallEntry>): Promise<CristoBallEntry | undefined> {
    const payload = objectToSnake(fields);
    const { data, error } = await supabase
      .from("cristo_ball_entries")
      .update(payload)
      .eq("id", id)
      .select()
      .maybeSingle();
    assertNoError(error, "updateCristoBallEntry");
    return rowToCamel<CristoBallEntry>(data);
  }
  async getCristoBallResults(seasonYear: number): Promise<CristoBallResults | undefined> {
    const { data, error } = await supabase
      .from("cristo_ball_results")
      .select("*")
      .eq("season_year", seasonYear)
      .maybeSingle();
    assertNoError(error, "getCristoBallResults");
    return rowToCamel<CristoBallResults>(data);
  }
  async upsertCristoBallResults(results: InsertCristoBallResults): Promise<CristoBallResults> {
    const existing = await this.getCristoBallResults(results.seasonYear);
    if (existing) {
      const payload = objectToSnake({
        actualPicks: results.actualPicks ?? existing.actualPicks,
        actualSeasonAnswers: results.actualSeasonAnswers ?? existing.actualSeasonAnswers,
        actualChoicePicks: results.actualChoicePicks ?? existing.actualChoicePicks,
        actualWinTotals: results.actualWinTotals ?? existing.actualWinTotals,
        actualNationalChamp: results.actualNationalChamp ?? existing.actualNationalChamp,
        actualPlayoffTeams: results.actualPlayoffTeams ?? existing.actualPlayoffTeams,
        actualHeisman: results.actualHeisman ?? existing.actualHeisman,
      });
      const { data, error } = await supabase
        .from("cristo_ball_results")
        .update(payload)
        .eq("id", existing.id)
        .select()
        .single();
      assertNoError(error, "upsertCristoBallResults(update)");
      return rowToCamel<CristoBallResults>(data)!;
    }
    const payload = objectToSnake({
      seasonYear: results.seasonYear,
      actualPicks: results.actualPicks ?? {},
      actualSeasonAnswers: results.actualSeasonAnswers ?? {},
      actualChoicePicks: results.actualChoicePicks ?? {},
      actualWinTotals: results.actualWinTotals ?? {},
      actualNationalChamp: results.actualNationalChamp ?? null,
      actualPlayoffTeams: results.actualPlayoffTeams ?? [],
      actualHeisman: results.actualHeisman ?? null,
    });
    const { data, error } = await supabase.from("cristo_ball_results").insert(payload).select().single();
    assertNoError(error, "upsertCristoBallResults(insert)");
    return rowToCamel<CristoBallResults>(data)!;
  }
  // Sets (or clears, with null) the dedicated Cristo-Ball entry lock deadline
  // for a season, independent of the actual-results fields. Creates the
  // cristo_ball_results row for the season if it doesn't exist yet, so an
  // admin can set the deadline before entering any actual results.
  async setCristoBallLockDeadline(seasonYear: number, lockDeadline: string | null): Promise<CristoBallResults> {
    const existing = await this.getCristoBallResults(seasonYear);
    if (existing) {
      const { data, error } = await supabase
        .from("cristo_ball_results")
        .update({ lock_deadline: lockDeadline })
        .eq("id", existing.id)
        .select()
        .single();
      assertNoError(error, "setCristoBallLockDeadline(update)");
      return rowToCamel<CristoBallResults>(data)!;
    }
    const payload = objectToSnake({
      seasonYear,
      actualPicks: {},
      actualSeasonAnswers: {},
      actualChoicePicks: {},
      actualWinTotals: {},
      actualNationalChamp: null,
      actualPlayoffTeams: [],
      actualHeisman: null,
      lockDeadline,
    });
    const { data, error } = await supabase.from("cristo_ball_results").insert(payload).select().single();
    assertNoError(error, "setCristoBallLockDeadline(insert)");
    return rowToCamel<CristoBallResults>(data)!;
  }

  async markCristoBallGraded(seasonYear: number, gradedAt: string): Promise<CristoBallResults> {
    const existing = await this.getCristoBallResults(seasonYear);
    if (!existing) {
      const { data, error } = await supabase
        .from("cristo_ball_results")
        .insert(objectToSnake({ seasonYear, actualPicks: {}, actualSeasonAnswers: {}, actualChoicePicks: {}, actualWinTotals: {}, actualPlayoffTeams: [], gradedAt }))
        .select()
        .single();
      assertNoError(error, "markCristoBallGraded(insert)");
      return rowToCamel<CristoBallResults>(data)!;
    }
    const { data, error } = await supabase
      .from("cristo_ball_results")
      .update({ graded_at: gradedAt })
      .eq("id", existing.id)
      .select()
      .single();
    assertNoError(error, "markCristoBallGraded(update)");
    return rowToCamel<CristoBallResults>(data)!;
  }

  // ---------- helpers ----------
  // ---------- history (read-only) ----------
  private async listHistoryTable<T>(table: string, orderBy: string, context: string): Promise<T[]> {
    // PostgREST caps a response at 1000 rows by default, so page through it.
    const out: Record<string, any>[] = [];
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase.from(table).select("*").order(orderBy).range(from, from + 999);
      if (isMissingTable(error)) return [];
      assertNoError(error, context);
      out.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    return rowsToCamel<T>(out);
  }
  listHistoricalSeasons() {
    return this.listHistoryTable<HistoricalSeason>("historical_seasons", "season_year", "listHistoricalSeasons");
  }
  listHistoricalPlayers() {
    return this.listHistoryTable<HistoricalPlayer>("historical_players", "id", "listHistoricalPlayers");
  }
  listPlayerAliases() {
    return this.listHistoryTable<PlayerAlias>("player_aliases", "alias", "listPlayerAliases");
  }
  listHistoricalResults() {
    return this.listHistoryTable<HistoricalResult>("historical_results", "id", "listHistoricalResults");
  }
  listHistoricalWeeklyScores() {
    return this.listHistoryTable<HistoricalWeeklyScore>("historical_weekly_scores", "id", "listHistoricalWeeklyScores");
  }

  private async gameIdsForWeek(weekId: number): Promise<number[]> {
    const { data, error } = await supabase.from("games").select("id").eq("week_id", weekId);
    assertNoError(error, "gameIdsForWeek");
    return (data ?? []).map((r: { id: number }) => r.id);
  }
}

export const storage = new DatabaseStorage();

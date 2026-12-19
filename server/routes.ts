import type { Express, Response } from "express";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { storage } from "./storage";
import { hashPassword, verifyPassword, generateToken, generateTempPassword, requireAuth, requireAdmin, toPublicUser, setAuthCookie, clearAuthCookie } from "./auth";
import {
  computePickType,
  pickTypeAfterSpreadChange,
  gradeCompletedGames,
  gradeProp,
  ensureMoneyGamesAssigned,
  upsetPickPoints,
  computeStandings,
  loadWeekPickData,
  selectCurrentStandingsWeek,
  computeSeasonStats,
  mapWithConcurrency,
  ATS_THRESHOLD,
  getCurrentSeasonYear,
  getCristoBallLockDeadline,
  gradeCristoBallEntry,
  cristoBallProgress,
} from "./scoring";
import { buildCristoBallProgress } from "./cristoball-progress";
import { CRISTO_BALL_CONTENDERS } from "./cristoball-config";
import { WAGER_MAX, WAGER_MIN, isValidWager, propCapMs, propClosed, propLockMs, wagerOf } from "@shared/outcome";
import { insertPropSchema, insertWeekSchema, type InsertWeek, type Week, insertCristoBallEntrySchema, insertCristoBallResultsSchema, insertCristoBallLockDeadlineSchema } from "@shared/schema";
import { checkGamesForWeek, getLiveScoresForWeek } from "./scores";
import { autoGradeEnabled, getAutoGradeStatus } from "./auto-grade";
import { importEspnGamesForWeek } from "./schedule";
import { getTeamInfo } from "./teams";
import { supabaseConnectionStatus } from "./supabase";
import { clearLoginFailures, lockoutMessage, loginLocked, recordLoginFailure } from "./rate-limit";
import { passwordResetEnabled, requestPasswordReset, verifyResetToken } from "./password-reset";
import { computeHistory, type CurrentSeasonInput } from "@shared/history";
import { computePlayoffStandings, playoffExtraAmount } from "@shared/playoff";
import { z } from "zod";
import { cached, invalidate, keys, prefixes, cacheStats } from "./cache";

export async function registerRoutes(httpServer: Server, app: Express): Promise<Server> {
  // ---------------- AUTH ----------------
  app.post("/api/auth/login", async (req, res) => {
    const schema = z.object({ email: z.string().email(), password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Email and password are required" });
    // Locked after too many failures for this account, even with the right
    // password, so guessing can't simply continue (see rate-limit.ts).
    const locked = loginLocked(parsed.data.email);
    if (!locked.allowed) {
      res.setHeader("Retry-After", String(Math.ceil(locked.retryAfterMs / 1000)));
      return res.status(429).json({ message: lockoutMessage(locked.retryAfterMs) });
    }
    const user = await storage.getUserByEmail(parsed.data.email);
    if (!user || !verifyPassword(parsed.data.password, user.passwordHash)) {
      // Counted for unknown emails too, so responses don't reveal which emails exist.
      recordLoginFailure(parsed.data.email);
      return res.status(401).json({ message: "Invalid email or password" });
    }
    clearLoginFailures(parsed.data.email);
    // Members have one session token, shared by every device they log in on,
    // so logging in on a phone (or the home-screen app, which keeps its own
    // cookies on iPhone) no longer logs them out everywhere else.
    let token = user.authToken;
    if (!token) {
      token = generateToken();
      await storage.updateUser(user.id, { authToken: token });
    }
    setAuthCookie(req, res, token);
    res.json({ user: toPublicUser({ ...user, authToken: token }) });
  });

  // Logs out this device only. Changing your password (or an admin reset)
  // signs out every device.
  app.post("/api/auth/logout", requireAuth, async (req, res) => {
    clearAuthCookie(req, res);
    res.json({ ok: true });
  });

  // Public: lets the login page know whether "Forgot password?" can email a link.
  app.get("/api/auth/config", (_req, res) => {
    res.json({ passwordResetEnabled: passwordResetEnabled() });
  });

  // Always answers the same way whether or not the email is a member's, so
  // the form can't be used to find out who's in the league. Rate-limited.
  app.post("/api/auth/forgot-password", async (req, res) => {
    if (!passwordResetEnabled()) return res.status(503).json({ message: "Password reset by email isn't set up. Ask the commissioner." });
    const parsed = z.object({ email: z.string().email().max(254) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Enter a valid email address" });
    // Send in the background so response time doesn't reveal whether it matched.
    requestPasswordReset(parsed.data.email, req.ip ?? "unknown").catch((err) =>
      console.error("[password-reset] email failed:", err instanceof Error ? err.message : err),
    );
    res.json({ ok: true });
  });

  // Sets a new password from an emailed link, signs out every other device,
  // and logs this one in.
  app.post("/api/auth/reset-password", async (req, res) => {
    if (!passwordResetEnabled()) return res.status(503).json({ message: "Password reset by email isn't set up. Ask the commissioner." });
    const parsed = z.object({ token: z.string().min(1).max(200), newPassword: z.string().min(6).max(200) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "New password must be at least 6 characters" });
    const user = await verifyResetToken(parsed.data.token);
    if (!user) return res.status(400).json({ message: "This reset link has expired or was already used. Ask for a new one." });
    const token = generateToken();
    const updated = await storage.updateUser(user.id, {
      passwordHash: hashPassword(parsed.data.newPassword),
      mustChangePassword: false,
      authToken: token,
    });
    setAuthCookie(req, res, token);
    res.json({ user: toPublicUser(updated ?? { ...user, authToken: token }) });
  });

  app.get("/api/auth/me", requireAuth, async (req, res) => {
    // Renew the cookie's lifetime whenever the app opens, so members who
    // keep using it stay logged in. Header bearer tokens have no cookie to renew.
    const token = req.user!.authToken;
    if (token && !req.headers.authorization) setAuthCookie(req, res, token);
    res.json({ user: toPublicUser(req.user!) });
  });

  app.post("/api/auth/change-password", requireAuth, async (req, res) => {
    const schema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(6) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "New password must be at least 6 characters" });
    // Wrong current passwords count toward the same per-account lockout as logins.
    const locked = loginLocked(req.user!.email);
    if (!locked.allowed) {
      res.setHeader("Retry-After", String(Math.ceil(locked.retryAfterMs / 1000)));
      return res.status(429).json({ message: lockoutMessage(locked.retryAfterMs) });
    }
    if (!verifyPassword(parsed.data.currentPassword, req.user!.passwordHash)) {
      recordLoginFailure(req.user!.email);
      return res.status(400).json({ message: "Current password is incorrect" });
    }
    clearLoginFailures(req.user!.email);
    // A new token signs out every other device; this one stays logged in.
    const token = generateToken();
    await storage.updateUser(req.user!.id, {
      passwordHash: hashPassword(parsed.data.newPassword),
      mustChangePassword: false,
      authToken: token,
    });
    setAuthCookie(req, res, token);
    res.json({ ok: true });
  });

  // ---------------- MEMBER-FACING WEEKS/PICKS ----------------
  app.get("/api/weeks", requireAuth, async (_req, res) => {
    const weeks = await storage.listWeeks();
    res.json({ weeks });
  });

  // Cached per-user for 10s. Includes myPicks/myUpsetPick, so keyed by user
  // AND week. Invalidated on any write that changes the picks the caller
  // sees (their own pick, their upset pick, week status changes,
  // admin game edits).
  app.get("/api/weeks/:id/dashboard", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    const userId = req.user!.id;
    let week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });
    week = await ensureMoneyGamesAssigned(week);
    const lockedWeek = week;

    const payload = await cached(keys.dashboard(userId, weekId), 10_000, async () => {
      const allGames = await storage.listGamesByWeek(weekId);
      const selectedGames = allGames.filter((g) => g.isSelected);
      // No upset candidates are offered in a week with the bonus pick turned off.
      const availableForUpset = lockedWeek.upsetPickEnabled === false ? [] : allGames.filter((g) => !g.isSelected);

      const myPicks = await storage.listPicksByUser(userId, weekId);
      const myUpsetPick = await storage.getUpsetPick(weekId, userId);
      // Player props (none in earlier weeks): each locks at its own game's
      // kickoff, capped by the week (see propLockMs). lockTime is per prop.
      const props = (await storage.listPropsByWeek(weekId)).map((p) => ({
        ...p,
        lockTime: new Date(propLockMs(p, lockedWeek, allGames)).toISOString(),
      }));
      const propIds = new Set(props.map((p) => p.id));
      const myPropPicks = props.length === 0 ? [] : (await storage.listPropPicksByWeek(weekId)).filter((pp) => pp.userId === userId && propIds.has(pp.propId));

      const now = Date.now();
      const deadlinePassed = now >= new Date(lockedWeek.pickDeadline).getTime();

      return {
        week: lockedWeek,
        games: selectedGames,
        availableForUpset,
        myPicks,
        myUpsetPick: myUpsetPick ?? null,
        props,
        myPropPicks,
        // The latest any prop can lock (override or pick deadline); each
        // prop's own lock is props[i].lockTime.
        propLockTime: new Date(propCapMs(lockedWeek)).toISOString(),
        deadlinePassed,
        locked: lockedWeek.status !== "open" || deadlinePassed,
      };
    });

    res.json(payload);
  });

  app.post("/api/weeks/:id/picks", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });

    const schema = z.object({ gameId: z.number(), selectedTeam: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "gameId and selectedTeam are required" });

    const game = await storage.getGame(parsed.data.gameId);
    if (!game || game.weekId !== weekId || !game.isSelected) {
      return res.status(400).json({ message: "That game is not part of this week's slate" });
    }
    if (![game.awayTeam, game.homeTeam].includes(parsed.data.selectedTeam)) {
      return res.status(400).json({ message: "selectedTeam must be one of the two teams playing" });
    }

    const now = Date.now();
    if (week.status !== "open" || now >= new Date(week.pickDeadline).getTime() || now >= new Date(game.kickoff).getTime()) {
      return res.status(403).json({ message: "Picks are locked for this game or week" });
    }

    const pick = await storage.upsertPick({
      gameId: game.id,
      userId: req.user!.id,
      selectedTeam: parsed.data.selectedTeam,
      submittedAt: new Date().toISOString(),
    });
    // Invalidate: this user's dashboard for this week (their picks changed)
    // and the grid for this week (consensus % changed).
    invalidate(`dashboard:v1:${req.user!.id}:${weekId}`);
    invalidate(keys.grid(weekId));
    res.json({ pick });
  });

  // Saves several picks for this week in one request. The This Week page no
  // longer uses this: it saves each tap through POST /api/weeks/:id/picks
  // above. Kept for compatibility with older open pages and scripts.
  //
  // Each entry is validated the same way as the single-pick route above, but
  // independently: a bad entry (game not in this slate, team not playing,
  // that specific game's kickoff already passed) is skipped and reported
  // rather than failing the whole batch, since the rest may still be valid.
  app.post("/api/weeks/:id/picks/batch", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });

    const schema = z.object({
      picks: z.array(z.object({ gameId: z.number(), selectedTeam: z.string().min(1) })).min(1).max(100),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "picks must be a non-empty array of {gameId, selectedTeam}" });

    if (week.status !== "open" || Date.now() >= new Date(week.pickDeadline).getTime()) {
      return res.status(403).json({ message: "Picks are locked for this week" });
    }

    const saved: { gameId: number; selectedTeam: string }[] = [];
    const skipped: { gameId: number; message: string }[] = [];
    const now = Date.now();

    // Each entry is fully isolated: a thrown error while saving one pick
    // (a transient DB hiccup, a dropped Supabase connection, anything
    // unexpected) must never take down entries that come after it in the
    // array, and must never erase entries that already succeeded before it.
    // A partial response is always better than a crashed one.
    for (const entry of parsed.data.picks) {
      try {
        const game = await storage.getGame(entry.gameId);
        if (!game || game.weekId !== weekId || !game.isSelected) {
          skipped.push({ gameId: entry.gameId, message: "Not part of this week's slate" });
          continue;
        }
        if (![game.awayTeam, game.homeTeam].includes(entry.selectedTeam)) {
          skipped.push({ gameId: entry.gameId, message: "Not one of the two teams playing" });
          continue;
        }
        if (now >= new Date(game.kickoff).getTime()) {
          skipped.push({ gameId: entry.gameId, message: "Kickoff already passed" });
          continue;
        }
        await storage.upsertPick({
          gameId: game.id,
          userId: req.user!.id,
          selectedTeam: entry.selectedTeam,
          submittedAt: new Date().toISOString(),
        });
        saved.push({ gameId: game.id, selectedTeam: entry.selectedTeam });
      } catch (err) {
        console.error(`picks/batch: failed to save gameId=${entry.gameId} for userId=${req.user!.id}`, err);
        skipped.push({ gameId: entry.gameId, message: "Couldn't save this one — try again" });
      }
    }

    if (saved.length > 0) {
      invalidate(`dashboard:v1:${req.user!.id}:${weekId}`);
      invalidate(keys.grid(weekId));
    }
    res.json({ saved, skipped });
  });

  // ---------------- WAGER ----------------
  // On a wager game (games.is_wager_game) a member risks WAGER_MIN-WAGER_MAX
  // points on their pick: right scores +wager, wrong scores -wager. The wager
  // is saved separately from the team, like the Lock of the Week, and rides on
  // the existing pick (a pick with no wager saved counts as WAGER_MIN). Same
  // lock rules as the pick itself: week open, before the pick deadline and
  // before this game's kickoff, so the wager can't be changed once the game
  // starts. The pick upsert never touches `wager`, so changing the team keeps it.
  app.post("/api/weeks/:id/wager", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });

    const body = (req.body ?? {}) as { gameId?: unknown; wager?: unknown };
    if (typeof body.gameId !== "number" || !Number.isInteger(body.gameId)) {
      return res.status(400).json({ message: "gameId is required" });
    }
    if (!isValidWager(body.wager)) {
      return res.status(400).json({ message: `A wager must be a whole number from ${WAGER_MIN} to ${WAGER_MAX}` });
    }

    const game = await storage.getGame(body.gameId);
    if (!game || game.weekId !== weekId || !game.isSelected) {
      return res.status(400).json({ message: "That game is not part of this week's slate" });
    }
    if (game.isWagerGame !== true) {
      return res.status(400).json({ message: "This game doesn't take a wager" });
    }
    const now = Date.now();
    if (week.status !== "open" || now >= new Date(week.pickDeadline).getTime() || now >= new Date(game.kickoff).getTime()) {
      return res.status(403).json({ message: "Wagers are locked for this game or week" });
    }

    const pick = await storage.setPickWager(game.id, req.user!.id, body.wager);
    if (!pick) return res.status(400).json({ message: "Pick a team before setting your wager" });
    invalidate(`dashboard:v1:${req.user!.id}:${weekId}`);
    invalidate(keys.grid(weekId));
    res.json({ pick });
  });

  app.post("/api/weeks/:id/upset-pick", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });
    if (week.upsetPickEnabled === false) {
      return res.status(400).json({ message: "There is no bonus underdog pick this week" });
    }

    const schema = z.object({ gameId: z.number() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "gameId is required" });

    const game = await storage.getGame(parsed.data.gameId);
    if (!game || game.weekId !== weekId) {
      return res.status(400).json({ message: "Game not found in this week" });
    }
    if (game.isSelected) {
      return res.status(400).json({ message: "Your bonus underdog pick has to be a game that's not already on the main slate" });
    }

    const now = Date.now();
    if (week.status !== "open" || now >= new Date(week.pickDeadline).getTime() || now >= new Date(game.kickoff).getTime()) {
      return res.status(403).json({ message: "The bonus pick is locked for this game or week" });
    }

    // Changing an existing pick is only allowed while its game hasn't started,
    // otherwise a member could swap away from an underdog that's losing.
    const existing = await storage.getUpsetPick(weekId, req.user!.id);
    if (existing && existing.gameId !== game.id) {
      const existingGame = await storage.getGame(existing.gameId);
      if (existingGame && now >= new Date(existingGame.kickoff).getTime()) {
        return res.status(403).json({ message: "Your bonus pick's game has already kicked off, so it can't be changed" });
      }
    }

    const underdogTeam = game.favoriteTeam === game.awayTeam ? game.homeTeam : game.awayTeam;

    const upsetPick = await storage.upsertUpsetPick({
      weekId,
      userId: req.user!.id,
      gameId: game.id,
      underdogTeam,
      favoriteTeam: game.favoriteTeam,
      spread: game.spread,
      submittedAt: new Date().toISOString(),
    });
    invalidate(`dashboard:v1:${req.user!.id}:${weekId}`);
    invalidate(keys.grid(weekId));
    res.json({ upsetPick, potentialPoints: upsetPickPoints(game.spread) });
  });

  // ---------------- PLAYER PROPS ----------------
  // Over/under picks on a player's stat line. Each prop closes on its own at
  // its game's kickoff, never later than the week's prop cap (the admin's
  // prop lock time if set, else the pick deadline); see propLockMs.
  // Changeable until then, only while the week is open. Props are separate from game picks, so they can never be a Lock of
  // the Week and never have their points doubled. Auth, per-member rate
  // limits and ownership (the pick is always written for the session's own
  // user) come from requireAuth.
  app.post("/api/props/:id/pick", requireAuth, async (req, res) => {
    const propId = Number(req.params.id);
    const parsed = z.object({ selection: z.enum(["over", "under"]) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "selection must be over or under" });

    const prop = Number.isInteger(propId) ? await storage.getProp(propId) : undefined;
    if (!prop) return res.status(404).json({ message: "Prop not found" });
    const week = await storage.getWeek(prop.weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });
    const games = await storage.listGamesByWeek(week.id);
    if (propClosed(prop, week, games, Date.now())) {
      return res.status(403).json({ message: "This prop is locked" });
    }

    const pick = await storage.upsertPropPick({
      propId: prop.id,
      userId: req.user!.id,
      selection: parsed.data.selection,
      submittedAt: new Date().toISOString(),
    });
    invalidate(`dashboard:v1:${req.user!.id}:${week.id}`);
    invalidate(keys.grid(week.id));
    res.json({ propPick: pick });
  });

  // ---------------- LOCK OF THE WEEK ----------------
  // Only in weeks with lockOfWeekEnabled. A member marks exactly one of their
  // saved picks as their lock (double points if right, minus the base if
  // wrong). Setting, moving or clearing it is allowed only while the week is
  // open and the game involved (and the game of any existing lock) has not
  // kicked off, so a lock can't be moved off a game that is going badly.
  // Changing the team on a locked game does not touch the lock (the pick's
  // is_lock column is not part of the pick upsert).
  // Auth, per-member rate limits and ownership (the pick is looked up by the
  // session's own user id, never one from the request) come from requireAuth.
  async function checkLockWeek(req: { params: { id?: string } }, res: Response) {
    const weekId = Number(req.params.id);
    const week = Number.isInteger(weekId) ? await storage.getWeek(weekId) : undefined;
    if (!week) {
      res.status(404).json({ message: "Week not found" });
      return null;
    }
    if (week.lockOfWeekEnabled !== true) {
      res.status(400).json({ message: "There is no Lock of the Week this week" });
      return null;
    }
    if (week.status !== "open" || Date.now() >= new Date(week.pickDeadline).getTime()) {
      res.status(403).json({ message: "Picks are locked for this week" });
      return null;
    }
    return week;
  }

  // The member's current lock game, if any, and whether it has kicked off.
  async function currentLock(weekId: number, userId: number) {
    const picks = await storage.listPicksByUser(userId, weekId);
    const locked = picks.find((p) => p.isLock === true);
    if (!locked) return null;
    const game = await storage.getGame(locked.gameId);
    return { pick: locked, started: !!game && Date.now() >= new Date(game.kickoff).getTime() };
  }

  app.post("/api/weeks/:id/lock-pick", requireAuth, async (req, res) => {
    const week = await checkLockWeek(req, res);
    if (!week) return;
    const weekId = week.id;
    const userId = req.user!.id;

    const parsed = z.object({ gameId: z.number().int() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "gameId is required" });

    const game = await storage.getGame(parsed.data.gameId);
    if (!game || game.weekId !== weekId || !game.isSelected) {
      return res.status(400).json({ message: "That game is not part of this week's slate" });
    }
    if (game.isWagerGame === true) {
      return res.status(400).json({ message: "A wager game can't be your lock; your wager is already the risk" });
    }
    if (Date.now() >= new Date(game.kickoff).getTime()) {
      return res.status(403).json({ message: "That game has already kicked off, so it can't be your lock" });
    }
    const pick = await storage.getPick(game.id, userId);
    if (!pick) {
      return res.status(400).json({ message: "Make a pick on this game before locking it" });
    }

    const existing = await currentLock(weekId, userId);
    if (existing?.pick.gameId === game.id) return res.json({ lockGameId: game.id });
    if (existing?.started) {
      return res.status(403).json({ message: "Your lock's game has already kicked off, so it can't be changed" });
    }

    await storage.setPickLock(weekId, userId, game.id);
    invalidate(`dashboard:v1:${userId}:${weekId}`);
    invalidate(keys.grid(weekId));
    res.json({ lockGameId: game.id });
  });

  app.delete("/api/weeks/:id/lock-pick", requireAuth, async (req, res) => {
    const week = await checkLockWeek(req, res);
    if (!week) return;
    const userId = req.user!.id;
    const existing = await currentLock(week.id, userId);
    if (!existing) return res.json({ lockGameId: null });
    if (existing.started) {
      return res.status(403).json({ message: "Your lock's game has already kicked off, so it can't be changed" });
    }
    await storage.setPickLock(week.id, userId, null);
    invalidate(`dashboard:v1:${userId}:${week.id}`);
    invalidate(keys.grid(week.id));
    res.json({ lockGameId: null });
  });

  // ---------------- STANDINGS ----------------
  // Cached for 30s. Standings only change when a week is graded, which is
  // a manual admin action — 30s is well below any real refresh cadence and
  // still keeps game-day load minimal. Invalidated in the grading handler.
  app.get("/api/standings", requireAuth, async (_req, res) => {
    const payload = await cached(keys.standings(), 30_000, async () => {
      const weeks = await storage.listWeeks();
      // Load every week's picks once and share them between the current and
      // the prior-week standings below (each used to re-read the whole season).
      const weekData = await loadWeekPickData(weeks.map((w) => w.id));
      const rows = await computeStandings(undefined, weekData);
      // Live Cristo-Ball progress: how many questions have actuals entered so
      // far. Rows carry cristoBallLivePoints (earned so far, counted in totals).
      const cristoBallResults = await storage.getCristoBallResults(await getCurrentSeasonYear());
      const cristoBall = cristoBallResults ? cristoBallProgress(cristoBallResults) : null;
      const gradedWeeks = weeks.filter((w) => w.status === "graded").sort((a, b) => a.weekNumber - b.weekNumber);

      // Rank-change arrows compare the current standings to how they stood
      // before the most recently graded week's points were added. Only
      // meaningful once at least two weeks have been graded.
      let rowsWithChange = rows;
      if (gradedWeeks.length >= 2) {
        const priorWeekIds = gradedWeeks.slice(0, -1).map((w) => w.id);
        const priorRows = await computeStandings(priorWeekIds, weekData);
        const priorRankByUser = new Map(priorRows.map((r) => [r.userId, r.rank]));
        rowsWithChange = rows.map((r) => ({ ...r, previousRank: priorRankByUser.get(r.userId) ?? null }));
      }

      // The week being played: locked, past the pick deadline, or still open
      // with graded points from early games. Those points already count in
      // totals, so show the week too. An open week with no graded picks
      // stays hidden until the deadline.
      const currentWeek = selectCurrentStandingsWeek(weeks, weekData);

      return { rows: rowsWithChange, weeks: gradedWeeks, currentWeek, cristoBall };
    });
    res.json(payload);
  });

  // Playoff side pot. Same login requirement and cache lifetime as season
  // standings, and invalidated with them (the key sits under that prefix).
  app.get("/api/playoff/standings", requireAuth, async (_req, res) => {
    const payload = await cached(keys.playoffStandings(), 30_000, async () => {
      const seasonYear = await getCurrentSeasonYear();
      const [users, weeks, entries] = await Promise.all([
        storage.listUsers(),
        storage.listWeeks(),
        storage.listPlayoffPotEntries(seasonYear),
      ]);
      const paid = new Set(entries.filter((entry) => entry.paid).map((entry) => entry.userId));
      const extraByUser = new Map(entries.map((entry) => [entry.userId, playoffExtraAmount(entry.extraAmount)]));
      const playoffWeeks = weeks.filter((week) => week.seasonYear === seasonYear && week.isPlayoff === true);
      const pickLists = await mapWithConcurrency(playoffWeeks, 6, (week) => storage.listPicksByWeek(week.id));
      // Same members as season standings, including anyone hidden from the
      // weekly grid. That flag only drops a row from the grid.
      return computePlayoffStandings({
        seasonYear,
        players: users.map((user) => ({
          userId: user.id,
          name: user.name,
          paid: paid.has(user.id),
          extraAmount: extraByUser.get(user.id) ?? 0,
        })),
        weeks: playoffWeeks.map((week, index) => ({
          seasonYear: week.seasonYear,
          isPlayoff: true,
          picks: pickLists[index],
        })),
      });
    });
    res.json(payload);
  });

  // ---------------- HISTORY ----------------
  // Read-only. Past seasons come from the historical_* tables (hand-loaded);
  // the in-progress season contributes its graded weekly points from the live
  // standings. If the tables don't exist yet, answer available:false.
  app.get("/api/history", requireAuth, async (_req, res) => {
    const payload = await cached(keys.history(), 5 * 60_000, async () => {
      const [seasons, players, results, weekly] = await Promise.all([
        storage.listHistoricalSeasons(),
        storage.listHistoricalPlayers(),
        storage.listHistoricalResults(),
        storage.listHistoricalWeeklyScores(),
      ]);
      if (seasons.length === 0) return { available: false as const };

      // Best effort: a problem here must not take the whole History tab down.
      let current: CurrentSeasonInput | null = null;
      try {
        const weeks = await storage.listWeeks();
        if (weeks.length > 0) {
          const year = Math.max(...weeks.map((w) => w.seasonYear));
          const weekNumberById = new Map(weeks.filter((w) => w.seasonYear === year && w.status === "graded").map((w) => [w.id, w.weekNumber]));
          const rows = await computeStandings();
          const top = rows.find((r) => r.rank === 1 && r.totalPoints > 0);
          current = {
            year,
            leader: top ? { name: top.name, points: top.totalPoints } : null,
            weekly: rows.flatMap((r) =>
              Object.entries(r.weeklyPoints).flatMap(([weekId, points]) => {
                const weekNumber = weekNumberById.get(Number(weekId));
                return weekNumber == null ? [] : [{ weekNumber, name: r.name, userId: r.userId, points }];
              }),
            ),
          };
        }
      } catch (err) {
        console.error("history: skipping current-season weekly points", err instanceof Error ? err.message : err);
      }

      return { available: true as const, ...computeHistory({ seasons, players, results, weekly, current }) };
    });
    res.json(payload);
  });

  // ---------------- SEASON STATS ----------------
  // Every member's season stats from graded picks. Cached for 30s like
  // standings, and invalidated with them.
  app.get("/api/stats", requireAuth, async (_req, res) => {
    const payload = await cached(keys.seasonStats(), 30_000, () => computeSeasonStats());
    res.json(payload);
  });

  // ---------------- CRISTO-BALL ----------------
  app.get("/api/cristoball/me", requireAuth, async (req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const [entry, lockDeadline, results] = await Promise.all([
      storage.getCristoBallEntry(req.user!.id, seasonYear),
      getCristoBallLockDeadline(seasonYear),
      storage.getCristoBallResults(seasonYear),
    ]);
    const locked = lockDeadline != null && Date.now() >= new Date(lockDeadline).getTime();
    // Once entries are locked, decided actuals are public sports facts — share
    // them so members can see right/wrong per question as the season resolves.
    // Never sent before the lock, since picks could still be edited.
    const actuals =
      locked && results
        ? {
            actualPicks: results.actualPicks,
            actualSeasonAnswers: results.actualSeasonAnswers,
            actualChoicePicks: results.actualChoicePicks,
            actualWinTotals: results.actualWinTotals,
            actualNationalChamp: results.actualNationalChamp,
            actualPlayoffTeams: results.actualPlayoffTeams,
            actualHeisman: results.actualHeisman,
          }
        : null;
    res.json({ seasonYear, entry: entry ?? null, locked, lockDeadline, results: actuals });
  });

  // Progress view: what is decided, what is open, and every player's points
  // now and the most they could still reach. Only after entries lock, since it
  // shows everyone's remaining picks.
  app.get("/api/cristoball/progress", requireAuth, async (_req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const [lockDeadline, results, entries, users] = await Promise.all([
      getCristoBallLockDeadline(seasonYear),
      storage.getCristoBallResults(seasonYear),
      storage.listCristoBallEntries(seasonYear),
      storage.listUsers(),
    ]);
    const locked = lockDeadline != null && Date.now() >= new Date(lockDeadline).getTime();
    if (!locked) return res.status(403).json({ message: "Cristo-Ball progress opens once picks are locked" });
    if (!results) return res.status(404).json({ message: "No Cristo-Ball results yet" });
    res.json(
      buildCristoBallProgress({
        seasonYear,
        results,
        entries,
        users: users.map((u) => ({ id: u.id, name: u.name })),
        contenders: CRISTO_BALL_CONTENDERS[seasonYear],
      }),
    );
  });

  app.post("/api/cristoball/me", requireAuth, async (req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const lockDeadline = await getCristoBallLockDeadline(seasonYear);
    const locked = lockDeadline != null && Date.now() >= new Date(lockDeadline).getTime();
    if (locked) return res.status(403).json({ message: "Cristo-Ball picks are locked for this season" });

    const parsed = insertCristoBallEntrySchema.safeParse({ ...req.body, seasonYear });
    if (!parsed.success) return res.status(400).json({ message: "Invalid Cristo-Ball submission" });

    const entry = await storage.upsertCristoBallEntry({ ...parsed.data, userId: req.user!.id });
    res.json({ entry });
  });

  // ---------------- ADMIN CACHE INVALIDATION ----------------
  // Any admin write can change data reflected in cached reads (standings,
  // grid, dashboard) for someone. Rather than tracking exactly which
  // endpoints affect which caches, we invalidate all three prefixes on the
  // response of any successful (2xx) admin write. Over-invalidation costs
  // a recompute; under-invalidation shows stale data — the former is safer.
  //
  // Mounted before the admin routes so `res.on('finish')` is attached
  // before responses are sent.
  app.use("/api/admin", (req, res, next) => {
    const isWrite = req.method !== "GET" && req.method !== "HEAD";
    if (!isWrite) return next();
    res.on("finish", () => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        invalidate(prefixes.standings);
        invalidate(prefixes.grid);
        invalidate(prefixes.dashboard);
      }
    });
    next();
  });

  app.get("/api/admin/db-key-status", requireAdmin, async (_req, res) => {
    try {
      res.json(supabaseConnectionStatus());
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      // Resolution errors name the missing variable; they never include key material.
      res.status(500).json({ message: "Could not resolve the database key configuration.", detail: message });
    }
  });

  app.get("/api/admin/cristoball", requireAdmin, async (_req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const [entries, results, users, lockDeadline] = await Promise.all([
      storage.listCristoBallEntries(seasonYear),
      storage.getCristoBallResults(seasonYear),
      storage.listUsers(),
      getCristoBallLockDeadline(seasonYear),
    ]);
    const locked = lockDeadline != null && Date.now() >= new Date(lockDeadline).getTime();
    const entriesWithNames = entries.map((e) => ({
      ...e,
      userName: users.find((u) => u.id === e.userId)?.name ?? "Unknown",
    }));
    res.json({
      seasonYear,
      entries: entriesWithNames,
      results: results ?? null,
      members: users.map((u) => ({ id: u.id, name: u.name })),
      memberCount: users.length,
      submittedCount: entries.length,
      locked,
      lockDeadline,
    });
  });

  app.put("/api/admin/cristoball/results", requireAdmin, async (req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const parsed = insertCristoBallResultsSchema.safeParse({ ...req.body, seasonYear });
    if (!parsed.success) return res.status(400).json({ message: "Invalid Cristo-Ball results" });
    const results = await storage.upsertCristoBallResults(parsed.data);
    // Saved actuals count toward standings totals right away.
    invalidate(prefixes.standings);
    res.json({ results });
  });

  // Sets or clears the dedicated Cristo-Ball entry lock deadline, independent
  // of any week's pick deadline. Passing null reverts to the legacy fallback
  // (the earliest weekly pick deadline in the season).
  app.put("/api/admin/cristoball/lock-deadline", requireAdmin, async (req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const parsed = insertCristoBallLockDeadlineSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "lockDeadline must be an ISO date string or null" });
    if (parsed.data.lockDeadline !== null && Number.isNaN(new Date(parsed.data.lockDeadline).getTime())) {
      return res.status(400).json({ message: "lockDeadline must be a valid date" });
    }
    const results = await storage.setCristoBallLockDeadline(seasonYear, parsed.data.lockDeadline);
    res.json({ results, lockDeadline: results.lockDeadline });
  });

  app.post("/api/admin/cristoball/grade", requireAdmin, async (_req, res) => {
    const seasonYear = await getCurrentSeasonYear();
    const results = await storage.getCristoBallResults(seasonYear);
    if (!results) return res.status(400).json({ message: "Enter actual results before grading" });

    const entries = await storage.listCristoBallEntries(seasonYear);
    for (const entry of entries) {
      const { total, breakdown } = gradeCristoBallEntry(entry, results);
      await storage.updateCristoBallEntry(entry.id, { pointsEarned: total, pointsBreakdown: breakdown });
    }
    const graded = await storage.markCristoBallGraded(seasonYear, new Date().toISOString());
    invalidate(prefixes.standings);
    res.json({ results: graded, gradedCount: entries.length });
  });

  // ---------------- LIVE SCORES ----------------
  // Read-only scores from ESPN for games in progress. Cached for 60s, so the
  // whole league polling on game day costs at most one ESPN round per minute
  // per week. Nothing is written to the database.
  app.get("/api/weeks/:id/live-scores", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    if (!Number.isInteger(weekId) || weekId <= 0) return res.status(400).json({ message: "Invalid week" });
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });
    try {
      const payload = await cached(keys.liveScores(weekId), 60_000, () => getLiveScoresForWeek(weekId));
      res.json(payload);
    } catch {
      res.status(502).json({ message: "Live scores are unavailable right now" });
    }
  });

  // ---------------- TEAM LOGOS ----------------
  // Logo and abbreviation for every team in the week, from ESPN's teams list
  // (kept in memory). Cached 10 minutes per week.
  app.get("/api/weeks/:id/teams", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    if (!Number.isInteger(weekId) || weekId <= 0) return res.status(400).json({ message: "Invalid week" });
    const payload = await cached(keys.teams(weekId), 10 * 60_000, async () => {
      const games = await storage.listGamesByWeek(weekId);
      return { teams: await getTeamInfo(games.flatMap((g) => [g.awayTeam, g.homeTeam])) };
    });
    res.json(payload);
  });

  // ---------------- LEAGUE SPLIT ----------------
  // How the league picked each game, but only for games that have kicked
  // off: picks on those can no longer change, so showing the split can't
  // influence anyone. Cached 30s per week.
  app.get("/api/weeks/:id/consensus", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    if (!Number.isInteger(weekId) || weekId <= 0) return res.status(400).json({ message: "Invalid week" });
    const payload = await cached(keys.consensus(weekId), 30_000, async () => {
      const now = Date.now();
      const started = (await storage.listGamesByWeek(weekId)).filter((g) => g.isSelected && new Date(g.kickoff).getTime() <= now);
      const picks = started.length > 0 ? await storage.listPicksByWeek(weekId) : [];
      const games: Record<number, { awayCount: number; homeCount: number; totalPicks: number }> = {};
      for (const g of started) {
        const gamePicks = picks.filter((p) => p.gameId === g.id);
        const awayCount = gamePicks.filter((p) => p.selectedTeam === g.awayTeam).length;
        const homeCount = gamePicks.filter((p) => p.selectedTeam === g.homeTeam).length;
        games[g.id] = { awayCount, homeCount, totalPicks: awayCount + homeCount };
      }
      return { games };
    });
    res.json(payload);
  });

  // ---------------- PICKS GRID ----------------
  // Cached for 15s. The grid is only served once the week is locked, so
  // its contents can only change when admin edits game results or
  // regrades — both explicitly invalidated below.
  app.get("/api/weeks/:id/grid", requireAuth, async (req, res) => {
    const weekId = Number(req.params.id);
    let week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });

    const now = Date.now();
    const locked = week.status !== "open" || now >= new Date(week.pickDeadline).getTime();
    if (!locked) {
      return res.status(403).json({ message: "The picks grid unlocks once this week's picks are locked." });
    }
    week = await ensureMoneyGamesAssigned(week);

    const payload = await cached(keys.grid(weekId), 15_000, async () => {
      return await computeGrid(weekId);
    });
    return res.json(payload);
  });

  // Grid computation extracted so it can be called from inside `cached()`.
  // Kept as a nested helper on the closure so it has access to `storage`.
  async function computeGrid(weekId: number) {
    const week = await storage.getWeek(weekId);
    const allGames = await storage.listGamesByWeek(weekId);
    const selectedGames = allGames.filter((g) => g.isSelected);
    const weekPicks = await storage.listPicksByWeek(weekId);
    const weekUpsetPicks = await storage.listUpsetPicksByWeek(weekId);
    const weekProps = await storage.listPropsByWeek(weekId);
    const weekPropPicks = weekProps.length === 0 ? [] : await storage.listPropPicksByWeek(weekId);
    // Others' prop picks stay hidden per prop until that prop has locked.
    // (The grid itself is only served after the pick deadline, which caps
    // every prop's lock, so in practice every prop is revealed by then.)
    const now = Date.now();
    const revealedProps = week ? weekProps.filter((pr) => propClosed(pr, week, allGames, now)) : [];
    const revealedPropIds = new Set(revealedProps.map((pr) => pr.id));
    // Booted/bought-out members are excluded from the grid itself (and its
    // PDF export, which reads this same payload) but keep everything else
    // about them intact — standings, login, and their underlying picks rows
    // are untouched. Consensus % below is computed straight from weekPicks,
    // not from this filtered list, so it still reflects every pick actually
    // submitted.
    const members = (await storage.listUsers()).filter((m) => !m.hiddenFromGrid);

    // Season-cumulative weekly pick'em points through and including this
    // week (Cristo-Ball intentionally excluded — it's a separate
    // season-long component). Powers the "Total Points" column shown in the
    // grid PDF export.
    const totalPointsByUser = new Map<number, number>();
    for (const m of members) totalPointsByUser.set(m.id, 0);
    if (week) {
      const seasonWeeks = (await storage.listWeeks()).filter(
        (w) => w.seasonYear === week.seasonYear && w.weekNumber <= week.weekNumber,
      );
      const otherWeeks = await loadWeekPickData(seasonWeeks.filter((w) => w.id !== weekId).map((w) => w.id));
      for (const w of seasonWeeks) {
        const other = otherWeeks.get(w.id);
        const picks = other ? other.picks : weekPicks;
        const upsets = other ? other.upsets : weekUpsetPicks;
        const propPicks = other ? other.propPicks : weekPropPicks;
        for (const pp of propPicks) {
          if (pp.pointsEarned == null) continue;
          totalPointsByUser.set(pp.userId, (totalPointsByUser.get(pp.userId) ?? 0) + pp.pointsEarned);
        }
        for (const p of picks) {
          if (p.pointsEarned == null) continue;
          totalPointsByUser.set(p.userId, (totalPointsByUser.get(p.userId) ?? 0) + p.pointsEarned);
        }
        for (const u of upsets) {
          totalPointsByUser.set(u.userId, (totalPointsByUser.get(u.userId) ?? 0) + u.pointsEarned);
        }
      }
    }

    const grid = members.map((m) => {
      const picksByGame: Record<
        number,
        { selectedTeam: string; isCorrect: boolean | null; pointsEarned: number | null; isLock: boolean; wager: number | null }
      > = {};
      const wagerGameIds = new Set(selectedGames.filter((g) => g.isWagerGame === true).map((g) => g.id));
      // The grid is only served once picks are locked, so the lock is as
      // visible as the picks themselves. It is ignored in weeks without the feature.
      const lockEnabled = week?.lockOfWeekEnabled === true;
      for (const p of weekPicks) {
        if (p.userId === m.id) {
          picksByGame[p.gameId] = {
            selectedTeam: p.selectedTeam,
            isCorrect: p.isCorrect ?? null,
            pointsEarned: p.pointsEarned ?? null,
            // A wager game has no lock; its wager shows once picks are locked.
            isLock: lockEnabled && p.isLock === true && !wagerGameIds.has(p.gameId),
            wager: wagerGameIds.has(p.gameId) ? wagerOf(p) : null,
          };
        }
      }
      const upset = weekUpsetPicks.find((u) => u.userId === m.id) ?? null;
      const picksPoints = weekPicks
        .filter((p) => p.userId === m.id)
        .reduce((sum, p) => sum + (p.pointsEarned ?? 0), 0);
      const myPropPicks = weekPropPicks.filter((pp) => pp.userId === m.id);
      const propPicksPoints = myPropPicks.reduce((sum, pp) => sum + (pp.pointsEarned ?? 0), 0);
      const weekPoints = picksPoints + (upset?.pointsEarned ?? 0) + propPicksPoints;
      const propPicksOut: Record<number, { selection: string; isCorrect: boolean | null; pointsEarned: number | null }> = {};
      for (const pp of myPropPicks) {
        if (revealedPropIds.has(pp.propId)) propPicksOut[pp.propId] = { selection: pp.selection, isCorrect: pp.isCorrect, pointsEarned: pp.pointsEarned };
      }
      return {
        userId: m.id,
        name: m.name,
        weekPoints,
        totalPoints: totalPointsByUser.get(m.id) ?? 0,
        picks: picksByGame,
        propPicks: propPicksOut,
        upsetPick: upset
          ? {
              underdogTeam: upset.underdogTeam,
              favoriteTeam: upset.favoriteTeam,
              spread: upset.spread,
              result: upset.result,
              pointsEarned: upset.pointsEarned,
              gameId: upset.gameId,
            }
          : null,
      };
    });
    grid.sort((a, b) => b.weekPoints - a.weekPoints);

    // Consensus % per game: how the league split on each side, based on
    // picks actually submitted so far. Follows the same reveal timing as the
    // grid itself (only computed/returned once the week is locked).
    const consensus: Record<
      number,
      { awayCount: number; homeCount: number; awayPct: number; homePct: number; totalPicks: number }
    > = {};
    for (const g of selectedGames) {
      const gamePicks = weekPicks.filter((p) => p.gameId === g.id);
      const awayCount = gamePicks.filter((p) => p.selectedTeam === g.awayTeam).length;
      const homeCount = gamePicks.filter((p) => p.selectedTeam === g.homeTeam).length;
      const totalPicks = awayCount + homeCount;
      consensus[g.id] = {
        awayCount,
        homeCount,
        awayPct: totalPicks > 0 ? Math.round((awayCount / totalPicks) * 100) : 0,
        homePct: totalPicks > 0 ? Math.round((homeCount / totalPicks) * 100) : 0,
        totalPicks,
      };
    }

    // Games members made upset picks on (usually not on the slate), so the
    // grid can show their live scores and project upset points.
    const upsetGameIds = new Set(weekUpsetPicks.map((u) => u.gameId));
    const upsetGames = allGames.filter((g) => upsetGameIds.has(g.id));

    return { week, games: selectedGames, grid, consensus, upsetGames, props: revealedProps };
  }

  // ---------------- ADMIN: MEMBERS ----------------
  // Attaches this season's playoff buy-in. A missing table (migration not run
  // yet) reads as nobody paid, so the members page still loads.
  async function withPlayoffPot<T extends { id: number }>(members: T[]) {
    const seasonYear = await getCurrentSeasonYear();
    const entries = await storage.listPlayoffPotEntries(seasonYear);
    const paid = new Set(entries.filter((entry) => entry.paid).map((entry) => entry.userId));
    const extraByUser = new Map(entries.map((entry) => [entry.userId, playoffExtraAmount(entry.extraAmount)]));
    return {
      seasonYear,
      members: members.map((member) => ({
        ...member,
        playoffPotPaid: paid.has(member.id),
        playoffPotExtra: extraByUser.get(member.id) ?? 0,
      })),
    };
  }

  app.get("/api/admin/members", requireAdmin, async (_req, res) => {
    const members = await storage.listUsers();
    res.json(await withPlayoffPot(members.map(toPublicUser)));
  });

  app.post("/api/admin/members", requireAdmin, async (req, res) => {
    const schema = z.object({ name: z.string().min(1), email: z.string().email(), isAdmin: z.boolean().optional() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Name and valid email are required" });

    const existing = await storage.getUserByEmail(parsed.data.email);
    if (existing) return res.status(409).json({ message: "A member with that email already exists" });

    const tempPassword = generateTempPassword();
    const user = await storage.createUser({
      name: parsed.data.name,
      email: parsed.data.email,
      passwordHash: hashPassword(tempPassword),
      isAdmin: parsed.data.isAdmin ?? false,
    });
    res.json({ member: toPublicUser(user), tempPassword });
  });

  app.patch("/api/admin/members/:id", requireAdmin, async (req, res) => {
    const schema = z.object({
      name: z.string().min(1).optional(),
      email: z.string().email().optional(),
      isAdmin: z.boolean().optional(),
      hiddenFromGrid: z.boolean().optional(),
      // This season's $30 playoff side pot. Not a column on users.
      playoffPotPaid: z.boolean().optional(),
      // Extra dollars on top of the buy-in. Whole dollars, $0 or more.
      playoffPotExtra: z.number().int().min(0).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid fields" });
    const id = Number(req.params.id);
    if (!Number.isInteger(id)) return res.status(400).json({ message: "Invalid member" });
    const { playoffPotPaid, playoffPotExtra, ...userFields } = parsed.data;
    let updated = await storage.getUser(id);
    if (!updated) return res.status(404).json({ message: "Member not found" });
    if (Object.keys(userFields).length > 0) {
      const saved = await storage.updateUser(id, userFields);
      if (!saved) return res.status(404).json({ message: "Member not found" });
      updated = saved;
    }
    if (playoffPotPaid !== undefined || playoffPotExtra !== undefined) {
      const seasonYear = await getCurrentSeasonYear();
      if (playoffPotPaid !== undefined) {
        await storage.setPlayoffPotPaid(id, seasonYear, playoffPotPaid);
      }
      if (playoffPotExtra !== undefined) {
        await storage.setPlayoffPotExtra(id, seasonYear, playoffPotExtra);
      }
      // Playoff standings sit under the standings cache prefix.
      invalidate(prefixes.standings);
    }
    const body = await withPlayoffPot([toPublicUser(updated)]);
    res.json({ member: body.members[0], seasonYear: body.seasonYear });
  });

  app.delete("/api/admin/members/:id", requireAdmin, async (req, res) => {
    await storage.deleteUser(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post("/api/admin/members/:id/reset-password", requireAdmin, async (req, res) => {
    const tempPassword = generateTempPassword();
    const updated = await storage.updateUser(Number(req.params.id), {
      passwordHash: hashPassword(tempPassword),
      mustChangePassword: true,
      authToken: null,
    });
    if (!updated) return res.status(404).json({ message: "Member not found" });
    res.json({ member: toPublicUser(updated), tempPassword });
  });

  // ---------------- ADMIN: WEEKS ----------------
  app.post("/api/admin/weeks", requireAdmin, async (req, res) => {
    const parsed = insertWeekSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid week data", errors: parsed.error.issues });
    const week = await storage.createWeek(parsed.data as InsertWeek);
    res.json({ week });
  });

  app.patch("/api/admin/weeks/:id", requireAdmin, async (req, res) => {
    const schema = z.object({
      label: z.string().optional(),
      pickDeadline: z.string().optional(),
      moneyGameCount: z.number().int().min(0).optional(),
      status: z.enum(["setup", "open", "locked", "graded"]).optional(),
      payoutAmount: z.number().min(0).nullable().optional(),
      payoutPaid: z.boolean().optional(),
      upsetPickEnabled: z.boolean().optional(),
      lockOfWeekEnabled: z.boolean().optional(),
      isPlayoff: z.boolean().optional(),
      // Optional ISO cap on prop locks (each prop locks at its game's kickoff, never later than this or the pick deadline); null removes the cap.
      propLockTime: z.string().refine((s) => !Number.isNaN(Date.parse(s))).nullable().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid fields" });
    const weekId = Number(req.params.id);
    const fields: Partial<Week> = { ...parsed.data };

    const current = await storage.getWeek(weekId);
    if (!current) return res.status(404).json({ message: "Week not found" });
    if (parsed.data.lockOfWeekEnabled !== undefined && parsed.data.lockOfWeekEnabled !== (current.lockOfWeekEnabled === true)) {
      // Grading reads this setting on every run, so changing it after some
      // picks are graded would silently re-score them differently next time.
      const graded = (await storage.listPicksByWeek(weekId)).some((p) => p.isCorrect != null);
      if (graded) {
        return res.status(409).json({ message: "Lock of the Week can't be turned on or off once this week has graded picks" });
      }
      // Money games depend on it too (none in lock weeks): have them redone.
      fields.moneyGamesAssigned = false;
    }
    let updated = await storage.updateWeek(weekId, fields);
    if (!updated) return res.status(404).json({ message: "Week not found" });
    updated = await ensureMoneyGamesAssigned(updated);
    res.json({ week: updated });
  });

  app.delete("/api/admin/weeks/:id", requireAdmin, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });

    const weekPicks = await storage.listPicksByWeek(weekId);
    const weekUpsetPicks = await storage.listUpsetPicksByWeek(weekId);
    const pickCount = weekPicks.length + weekUpsetPicks.length + (await storage.listPropPicksByWeek(weekId)).length;

    if (pickCount > 0 && req.query.force !== "true") {
      return res.status(409).json({
        message: `This week has ${pickCount} submitted pick(s). Deleting it will permanently erase them. Confirm to proceed.`,
        pickCount,
        requiresConfirmation: true,
      });
    }

    await storage.deleteWeek(weekId);
    res.json({ success: true });
  });

  app.get("/api/admin/weeks/:id", requireAdmin, async (req, res) => {
    const weekId = Number(req.params.id);
    let week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });
    week = await ensureMoneyGamesAssigned(week);
    const allGames = await storage.listGamesByWeek(weekId);
    const weekPicks = await storage.listPicksByWeek(weekId);
    const weekUpsetPicks = await storage.listUpsetPicksByWeek(weekId);
    const members = await storage.listUsers();
    const weekProps = await storage.listPropsByWeek(weekId);
    const weekPropPicks = weekProps.length === 0 ? [] : await storage.listPropPicksByWeek(weekId);

    const pickProgress = members.map((m) => ({
      userId: m.id,
      name: m.name,
      picksSubmitted: weekPicks.filter((p) => p.userId === m.id).length,
      hasUpsetPick: weekUpsetPicks.some((u) => u.userId === m.id),
      hiddenFromGrid: m.hiddenFromGrid,
    }));

    const hasGradedPoints =
      weekPicks.some((p) => p.pointsEarned != null) ||
      weekUpsetPicks.some((u) => u.pointsEarned != null) ||
      weekPropPicks.some((pp) => pp.pointsEarned != null);
    let weeklyWinners: { userId: number; name: string; points: number }[] = [];
    if (hasGradedPoints) {
      const pointsByUser = new Map<number, number>();
      for (const m of members) pointsByUser.set(m.id, 0);
      for (const p of weekPicks) {
        if (p.pointsEarned != null) pointsByUser.set(p.userId, (pointsByUser.get(p.userId) ?? 0) + p.pointsEarned);
      }
      for (const u of weekUpsetPicks) {
        pointsByUser.set(u.userId, (pointsByUser.get(u.userId) ?? 0) + u.pointsEarned);
      }
      for (const pp of weekPropPicks) {
        if (pp.pointsEarned != null) pointsByUser.set(pp.userId, (pointsByUser.get(pp.userId) ?? 0) + pp.pointsEarned);
      }
      const maxPoints = Math.max(...Array.from(pointsByUser.values()));
      weeklyWinners = members
        .filter((m) => pointsByUser.get(m.id) === maxPoints)
        .map((m) => ({ userId: m.id, name: m.name, points: maxPoints }));
    }

    res.json({
      week,
      games: allGames,
      pickProgress,
      ATS_THRESHOLD,
      weeklyWinners,
      props: weekProps.map((pr) => ({
        ...pr,
        pickCount: weekPropPicks.filter((pp) => pp.propId === pr.id).length,
        lockTime: new Date(propLockMs(pr, week, allGames)).toISOString(),
      })),
      // Effective cap: the override if set, else the pick deadline.
      propLockTime: new Date(propCapMs(week)).toISOString(),
      autoGrade: { enabled: autoGradeEnabled(), status: getAutoGradeStatus(weekId) },
    });
  });

  // ---------------- ADMIN: PLAYER PROPS ----------------
  // A prop's game is display context only; it must belong to the same week.
  async function gameInWeek(gameId: number | null | undefined, weekId: number) {
    if (gameId == null) return true;
    const game = await storage.getGame(gameId);
    return !!game && game.weekId === weekId;
  }

  app.post("/api/admin/weeks/:id/props", requireAdmin, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = Number.isInteger(weekId) ? await storage.getWeek(weekId) : undefined;
    if (!week) return res.status(404).json({ message: "Week not found" });
    const parsed = insertPropSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid prop", errors: parsed.error.issues });
    if (!(await gameInWeek(parsed.data.gameId, weekId))) return res.status(400).json({ message: "That game is not in this week" });
    const existing = await storage.listPropsByWeek(weekId);
    const prop = await storage.createProp({
      ...parsed.data,
      weekId,
      sortOrder: parsed.data.sortOrder ?? existing.reduce((m, p) => Math.max(m, p.sortOrder), 0) + 1,
    });
    res.json({ prop });
  });

  // Editing the line or points on a prop that already has a result regrades
  // its picks, so stored points never disagree with the prop.
  app.patch("/api/admin/props/:id", requireAdmin, async (req, res) => {
    const parsed = insertPropSchema.partial().safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid fields", errors: parsed.error.issues });
    const prop = await storage.getProp(Number(req.params.id));
    if (!prop) return res.status(404).json({ message: "Prop not found" });
    if (!(await gameInWeek(parsed.data.gameId, prop.weekId))) return res.status(400).json({ message: "That game is not in this week" });
    let updated = await storage.updateProp(prop.id, parsed.data);
    if (!updated) return res.status(404).json({ message: "Prop not found" });
    if (updated.actualValue != null && (parsed.data.line !== undefined || parsed.data.points !== undefined)) {
      updated = await gradeProp(updated.id, updated.actualValue);
    }
    res.json({ prop: updated });
  });

  app.delete("/api/admin/props/:id", requireAdmin, async (req, res) => {
    const prop = await storage.getProp(Number(req.params.id));
    if (!prop) return res.status(404).json({ message: "Prop not found" });
    const picks = await storage.listPropPicksByProp(prop.id);
    if (picks.length > 0) {
      return res.status(409).json({ message: `${picks.length} member(s) have picked this prop, so it can't be deleted` });
    }
    await storage.deleteProp(prop.id);
    res.json({ ok: true });
  });

  // Enter (or correct) the stat that actually happened. over if actual > line,
  // under if below, push if equal; sets every pick's points. null clears it.
  app.post("/api/admin/props/:id/result", requireAdmin, async (req, res) => {
    const parsed = z.object({ actualValue: z.number().finite().nullable() }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "actualValue must be a number (or null to clear)" });
    const propId = Number(req.params.id);
    if (!(await storage.getProp(propId))) return res.status(404).json({ message: "Prop not found" });
    const prop = await gradeProp(propId, parsed.data.actualValue);
    res.json({ prop });
  });

  // ---------------- ADMIN: GAME CANDIDATES / SELECTION ----------------
  app.post("/api/admin/weeks/:id/games/import", requireAdmin, async (req, res) => {
    const weekId = Number(req.params.id);
    const week = await storage.getWeek(weekId);
    if (!week) return res.status(404).json({ message: "Week not found" });

    const gameSchema = z.object({
      sourceFixtureId: z.string().optional(),
      awayTeam: z.string(),
      homeTeam: z.string(),
      awayRank: z.number().int().nullable().optional(),
      homeRank: z.number().int().nullable().optional(),
      favoriteTeam: z.string(),
      spread: z.number(),
      kickoff: z.string(),
      broadcast: z.string().nullable().optional(),
    });
    const schema = z.object({ games: z.array(gameSchema).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid game candidates", errors: parsed.error.issues });

    const existing = await storage.listGamesByWeek(weekId);
    const maxSort = existing.reduce((m, g) => Math.max(m, g.sortOrder), 0);

    const toInsert = parsed.data.games.map((g, idx) => ({
      weekId,
      sourceFixtureId: g.sourceFixtureId,
      awayTeam: g.awayTeam,
      homeTeam: g.homeTeam,
      awayRank: g.awayRank ?? null,
      homeRank: g.homeRank ?? null,
      favoriteTeam: g.favoriteTeam,
      spread: Math.abs(g.spread),
      kickoff: g.kickoff,
      broadcast: g.broadcast ?? null,
      pickType: computePickType(g.spread),
      isSelected: false,
      sortOrder: maxSort + idx + 1,
      status: "scheduled" as const,
    }));

    const created = await storage.createGames(toInsert);
    res.json({ games: created });
  });

  app.patch("/api/admin/games/:id", requireAdmin, async (req, res) => {
    const schema = z.object({
      isSelected: z.boolean().optional(),
      sortOrder: z.number().int().optional(),
      spread: z.number().optional(),
      favoriteTeam: z.string().optional(),
      kickoff: z.string().optional(),
      broadcast: z.string().nullable().optional(),
      // Base points for a correct pick (1-10); null goes back to the default.
      pointValue: z.number().int().min(1).max(10).nullable().optional(),
      // Explicit SU/ATS. Wins over anything derived from the spread.
      pickType: z.enum(["SU", "ATS"]).optional(),
      // Wager game: members risk 1-5 points on their pick (+/- the wager). Always
      // against the spread, and the point value doesn't apply.
      isWagerGame: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "Invalid fields" });
    const fields: Record<string, unknown> = { ...parsed.data };
    if (parsed.data.isWagerGame !== undefined) {
      // Flipping wager mode after picks are graded would score them differently
      // the next time the week is graded, so it's refused (like the lock setting).
      const current = await storage.getGame(Number(req.params.id));
      if (!current) return res.status(404).json({ message: "Game not found" });
      if ((current.isWagerGame === true) !== parsed.data.isWagerGame) {
        const graded = (await storage.listPicksByWeek(current.weekId)).some((p) => p.gameId === current.id && p.pointsEarned != null);
        if (graded) return res.status(409).json({ message: "Picks on this game are already graded, so wager mode can't be changed" });
      }
    }
    if (parsed.data.isWagerGame === true) {
      fields.pickType = "ATS";
      fields.pointValue = null;
    }
    if (parsed.data.pickType === undefined && parsed.data.isWagerGame !== true && (parsed.data.spread != null || parsed.data.isWagerGame === false)) {
      // The spread changed, or wager mode was turned off: recompute, except an ATS
      // game with a point value keeps ATS and a wager game is always ATS
      // (see pickTypeAfterSpreadChange).
      const current = await storage.getGame(Number(req.params.id));
      if (!current) return res.status(404).json({ message: "Game not found" });
      fields.pickType = pickTypeAfterSpreadChange(
        {
          pickType: current.pickType,
          pointValue: parsed.data.pointValue !== undefined ? parsed.data.pointValue : current.pointValue,
          isWagerGame: parsed.data.isWagerGame !== undefined ? parsed.data.isWagerGame : current.isWagerGame === true,
        },
        parsed.data.spread ?? current.spread,
      );
    }
    const updated = await storage.updateGame(Number(req.params.id), fields);
    if (!updated) return res.status(404).json({ message: "Game not found" });
    res.json({ game: updated });
  });

  app.delete("/api/admin/games/:id", requireAdmin, async (req, res) => {
    await storage.deleteGame(Number(req.params.id));
    res.json({ ok: true });
  });

  app.post("/api/admin/games/:id/result", requireAdmin, async (req, res) => {
    const schema = z.object({ awayScore: z.number().int().min(0), homeScore: z.number().int().min(0) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ message: "awayScore and homeScore are required" });
    const updated = await storage.updateGame(Number(req.params.id), {
      awayScore: parsed.data.awayScore,
      homeScore: parsed.data.homeScore,
      status: "final",
    });
    if (!updated) return res.status(404).json({ message: "Game not found" });
    res.json({ game: updated });
  });

  app.post("/api/admin/weeks/:id/grade", requireAdmin, async (req, res) => {
    try {
      const result = await gradeCompletedGames(Number(req.params.id));
      res.json({ ok: true, ...result });
    } catch (err) {
      res.status(400).json({ message: err instanceof Error ? err.message : "Failed to grade games" });
    }
  });

  // Adds the week's FBS games from ESPN as candidates and refreshes lines on
  // games without picks yet. Safe to run repeatedly.
  app.post("/api/admin/weeks/:id/games/import-espn", requireAdmin, async (req, res) => {
    const weekId = Number(req.params.id);
    if (!Number.isInteger(weekId) || weekId <= 0) return res.status(400).json({ message: "Invalid week" });
    try {
      const result = await importEspnGamesForWeek(weekId);
      res.json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : "Failed to import games";
      res.status(message === "Week not found" ? 404 : 500).json({ message });
    }
  });

  app.post("/api/admin/weeks/:id/check-games", requireAdmin, async (req, res) => {
    try {
      const result = await checkGamesForWeek(Number(req.params.id));
      res.json(result);
    } catch (err) {
      res.status(500).json({ message: err instanceof Error ? err.message : "Failed to check games" });
    }
  });

  return httpServer;
}

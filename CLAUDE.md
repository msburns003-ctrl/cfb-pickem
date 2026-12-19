# CFB Pick'em — Guide for Claude Code

This is the 2026 college football pick'em league app. Live site: https://cfb-pickem.pplx.app

Read this file before making changes. The "Rules that must not break" section lists product and security decisions the league has already settled.

Then read [`docs/PROJECT_NOTES.md`](docs/PROJECT_NOTES.md): current status, open items waiting on the commissioner, things not yet verified live, past decisions and trade-offs, and the backlog. Keep it up to date when you finish work.

## Stack

- **Frontend:** React + TypeScript + Vite, Tailwind CSS, shadcn/ui (Radix) components, TanStack Query, wouter routing. Source in `client/src/`.
- **Backend:** Express (TypeScript, run with `tsx`). Source in `server/`.
- **Shared types:** `shared/schema.ts` (Zod schemas + TypeScript types used by both sides).
- **Database:** Supabase Postgres, accessed only from the server through `@supabase/supabase-js` (`server/supabase.ts`, `server/storage.ts`). There is no ORM and no Supabase Realtime.
- **Hosting:** Perplexity `pplx.app` (static frontend + proxied Express backend) with Supabase as the database.

## Running locally

```bash
npm install
cp .env.example .env   # then fill in SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY
npm run dev            # Express + Vite dev server on http://localhost:5000
npm run check          # TypeScript type check (must pass before committing)
npm test               # Vitest tests (must pass before committing; CI runs them on every PR)
npm run build          # production build into dist/
```

Environment variables (`.env`, never committed):

| Variable | Purpose |
|---|---|
| `SUPABASE_URL` | Supabase project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only Supabase secret key (`sb_secret_...`, or the legacy `service_role` key). Bypasses row level security. Never put this in client code, logs, or git. |
| `CUSTOM_CRED_*_URL` / `CUSTOM_CRED_*_PROXY_AUTH_KEY` | Not set by hand. Injected by pplx.app when the saved Supabase credential is attached to the publish; the server then reaches Supabase through that relay (the real secret key is attached upstream). Resolution order: valid secret key → relay → anon fallback. |
| `SUPABASE_ANON_KEY` | Temporary fallback only. Used when the secret key is missing or is not actually a secret key, so a deploy before the new variable is set does not take the site down. The server logs an error until the secret key is in use. The browser never uses this key. |
| `PORT` | Optional, defaults to 5000 |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | Optional. Outgoing email for "forgot password" (e.g. Gmail with an app password). |
| `APP_URL` | Optional. The site's public `https://` address, used in reset links. |
| `RESET_TOKEN_SECRET` | Optional. 32+ random characters that sign reset links. "Forgot password" stays off unless this, `APP_URL` and the SMTP settings are all set. |
| `AUTO_GRADE` | Optional. Automatic scoring is on in production and off in local dev; set `on` or `off` to override. Leave it off locally unless you mean to write to the production database. |

Note: the session cookie uses the `__Host-` prefix and is always `Secure`, so a browser over plain `http://localhost` will not store it. Test logged-in flows against the deployed HTTPS site, or with `curl` using a cookie jar.

**Local dev talks to the real production database.** There is no separate staging database. Be careful with anything that writes data (grading, imports, seeding, deleting).

## Project layout

```
client/src/
  App.tsx               routes
  lib/queryClient.ts    fetch wrapper; API_BASE uses the "__PORT_5000__" placeholder
  lib/auth.tsx          auth context (session lives in an httpOnly cookie only)
  lib/theme.tsx         dark mode (choice kept in the __Host-theme cookie)
  lib/projection.ts     live pick status and projected points
  lib/grid-pdf.ts       weekly grid PDF export
  pages/                dashboard, grid, standings, stats, cristoball, profile, login
  pages/history.tsx     History tab: Hall of Fame, All-Time, Archive, Weekly records (read-only)
client/public/          app icons, favicon, web app manifest (home-screen install; no service worker)
  pages/admin/          weeks, week-detail, members, cristoball admin
server/
  index.ts              Express entry
  routes.ts             all /api routes (public + /api/admin/*)
  auth.ts               password hashing (scrypt), session cookie, temp passwords
  password-reset.ts     signed, single-use "forgot password" links (no DB table)
  rate-limit.ts         login lockout per account; per-member request limits (in memory)
  mailer.ts             outgoing email over SMTP
  scoring.ts            grading, ATS logic, upset points, standings
  scores.ts             fetches live and final scores from the ESPN public scoreboard
  auto-grade.ts         background job: saves final scores, grades, and sets up the next week
  schedule.ts           imports a week's games and lines from ESPN; creates the next week
  teams.ts              team logos and abbreviations from ESPN's teams list (in memory, no DB)
  storage.ts            all Supabase reads/writes
  cache.ts              in-memory response caching
shared/schema.ts        types and Zod validation shared by client and server
shared/history.ts       pure History tab computation (champions, all-time, archive, weekly records)
script/build.ts         production build
script/seed.ts          one-time admin seed (generates a random temp password)
supabase_migration.sql  database schema
supabase_migration_props.sql  standalone, idempotent migration for player props (run before publishing)
script/seed-week14-props.sql  Week 14 prop lines (hand-run, not run by the app)
supabase_migration_point_value.sql  standalone, idempotent migration for games.point_value
script/seed-week14-games.sql  Week 14 game setup: ATS, point values, week settings (hand-run)
supabase_migration_history.sql  standalone, idempotent migration for the five historical_* / player_aliases tables (run by hand before publishing)
supabase_migration_playoff.sql  standalone, idempotent migration for playoff weeks and the side pot
supabase_migration_playoff_extra.sql  standalone, idempotent migration for playoff_pot_entries.extra_amount
script/seed-history.sql  2014-2025 history data (hand-run in the Supabase SQL editor; the app never runs it)
supabase_rls_lockdown.sql  enable RLS and revoke anon access; run by hand only after the secret key is deployed
add_members.py          bulk member add (prompts for admin credentials)
security_review_*.md    past security reviews
tests/                  Vitest tests (in-memory stand-in for Supabase in tests/fake-storage.ts)
.github/workflows/ci.yml type check, tests and build on every pull request
```

Main tables: `users`, `weeks`, `games`, `picks`, `upset_picks`, `props`, `prop_picks`, plus the Cristo-Ball tables. See `supabase_migration.sql`.

## Rules that must not break

League rules (already decided, do not change without the commissioner's approval):

- A game is picked **against the spread (ATS)** when `abs(spread) > 5.5`, otherwise **straight up (SU)**. See `ATS_THRESHOLD` in `server/scoring.ts`.
- **Money games** are worth 2 points. How many there are each week (`moneyGameCount`) varies by week.
- **Per-game point values**: `games.point_value` (1-10, nullable) is what a correct pick on that game earns (`gamePointValue` in `shared/outcome.ts`: the value if set, else 2 for a money game, else 1). Games with a value are never money games (`assignMoneyGames` skips them). An admin can set the value and `pickType` (SU/ATS) per game; an explicit `pickType` is respected, and a spread-only edit or ESPN refresh recomputes the type except that an ATS game with a point value stays ATS (`pickTypeAfterSpreadChange`). Never compute points with `isMoneyGame ? 2 : 1` directly.
- **One upset pick per member per week**, scored by `upsetPickPoints(spread)`: spread ≥ 15 → 3 pts, ≥ 7.5 → 2 pts, ≥ 0.5 → 1 pt.
- **Tied members share the same rank** in standings (no tiebreaker). A tie for a weekly win shows as a PUSH.
- Games are auto-populated each week from ESPN (FBS games with betting lines, `server/schedule.ts`): when the latest week is fully graded, the background job creates the next week in `setup` and imports its games; admins can also click **Import from ESPN** on a week. The admin chooses the slate by toggling `isSelected` and opens the week. Lines are only refreshed on games nobody has picked yet.
- Grading runs through the app's own grading code (`gradeCompletedGames` in `server/scoring.ts`). It runs automatically: every 5 minutes `server/auto-grade.ts` saves final scores from ESPN and grades once the week's picks are locked. Admins can still check and grade manually (`POST /api/admin/weeks/:id/check-games` and `/grade`), and hand-entered scores are never overwritten.
- **Per-week settings** (`weeks.upset_pick_enabled`, default on; `weeks.lock_of_week_enabled`, default off): the defaults are how every earlier week was played, so never change grading for a week without the setting. When the upset pick is off, the endpoint returns 400 and no candidates are offered.
- **Lock of the Week** (only weeks with `lockOfWeekEnabled`): each member may mark exactly one saved pick as their lock (`picks.is_lock`). Correct = 2 x the game's base points (`gamePointValue`), wrong = minus the base, ATS push = 0. Non-lock picks are unchanged and `is_lock` is ignored in other weeks. The lock can be set, moved or cleared only while the week is open and neither the new game nor the existing lock's game has kicked off; changing the team on the locked game keeps the lock. Lock weeks have no money games. `pointsEarned` can therefore be **negative**: always test it with `!= null`, never truthiness, and don't assume totals are >= 0.
- **Wager games** (`games.is_wager_game`, default false; `picks.wager`, null elsewhere; migration `supabase_migration_wager.sql`): on a wager game each member risks 1-5 points (`WAGER_MIN`/`WAGER_MAX`, `isValidWager` in `shared/outcome.ts`). Right = +wager, wrong = -wager, ATS push = 0, no pick = 0; a pick with no wager saved counts as 1 (`wagerOf`). Scoring goes through `scorePick` (`shared/outcome.ts`), used by `gradeCompletedGames` and the live projection; point value, money-game flag and Lock of the Week are ignored on a wager game, and a wager game can't be a lock or a money game. A wager game is always ATS (`pickTypeAfterSpreadChange`; the admin toggle forces ATS and clears the point value). The wager is saved on its own through `POST /api/weeks/:id/wager` (pick must exist; same locks as the pick: week open, before the pick deadline and the game's kickoff); the pick upsert never touches `wager`, so changing the team keeps it. The Grid shows each member's wager once picks are locked. The admin can't flip wager mode once picks on the game are graded. `pointsEarned` is negative on a lost wager, same caution as the lock.
- **Player props** (`props`, `prop_picks`; absent in earlier weeks, which are unaffected): over/under picks on a player's stat line, worth `props.points` (default 1) when right, 0 when wrong or a push. **All props in a week lock together** at `propLockMs(week, games)` in `shared/outcome.ts`: `weeks.prop_lock_time` if set, else the earliest kickoff of the week's selected games, else the pick deadline, and never later than the week's `pickDeadline`. A prop's `game_id` is display context only, never used for locking. Picks are changeable until then, only while the week is `open`. Props are graded only when an admin enters the actual stat (`POST /api/admin/props/:id/result`; over if actual > line, under if <, push if equal; re-entering or editing line/points regrades); `gradeCompletedGames` and auto-grade never touch them. A prop can't be a Lock of the Week and its points are never doubled. Prop points count in weekly totals, standings, season stats and the grid, like upset points; other members' prop picks are shown only once props have locked. A prop with picks can't be deleted.
- Members log in with email and password.

Security rules:

- **No `localStorage`, `sessionStorage`, or `indexedDB` anywhere in the client bundle.** The session lives in an httpOnly cookie only. Small per-device preferences (like the theme) use a `__Host-` cookie instead. No service worker or Cache Storage.
- **Cookie names must use the `__Host-` prefix** (`Secure`, `Path=/`, no `Domain`). The pplx.app proxy drops any other cookie name.
- **Never commit secrets**: no passwords, API keys, Supabase keys, or member credential files. `.env`, `*.db` files, and `league_members_temp_passwords.csv` are git-ignored; keep it that way.
- **The Supabase secret key stays on the server.** `SUPABASE_SERVICE_ROLE_KEY` is read only in `server/supabase.ts`. Do not prefix it for Vite, do not import that module from the client, and do not log the value. The public anon key is a temporary fallback and must not be given policies.
- Passwords are hashed with scrypt in `salt:hash` format (`server/auth.ts`). Never log or return password hashes or session tokens.
- Rate limits are keyed by account, never by IP (`server/rate-limit.ts`): the host's proxy hides client IPs and members often share a network. Login is locked per account after 5 failures in 15 minutes; authenticated requests are capped per member inside `requireAuth`.
- Every `/api/admin/*` route must require an admin session. Validate request bodies with Zod.
- The frontend calls the API through `API_BASE` in `client/src/lib/queryClient.ts`. Keep the `"__PORT_5000__"` placeholder exactly as is; the deploy step rewrites it. Don't hard-code hostnames.

## How changes get deployed

**Pushing to GitHub does not update the live site.** The live site is published from Perplexity Computer, which builds from this repo.

Workflow:

1. Make changes on a branch or on `main`, run `npm run check` (and `npm run build`), then commit and push to GitHub.
2. Every code or feature change needs a short **security review** document before it is published (see the `security_review_*.md` files for the format). Data-only work like game imports, picks, password resets and grading doesn't need one.
3. In Perplexity, ask Computer to **pull the latest code from GitHub** and publish. It will build, review, and ask before publishing. It never auto-publishes.

To keep the two copies in sync, always push your Claude Code work to GitHub before asking Perplexity to make further changes.

## Coding conventions

- TypeScript everywhere; `npm run check` must pass with zero errors.
- `npm test` must pass. Add or update tests when changing league rules, scoring, grading, imports or auth; tests never touch Supabase or ESPN.
- Keep all database access inside `server/storage.ts`; routes call storage methods.
- Reuse existing shadcn/ui components in `client/src/components/ui/` rather than adding new UI libraries.
- Times are stored in UTC and displayed in Eastern Time.
- Keep commits small, with clear messages describing the user-visible change.

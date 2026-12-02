# Project notes — status, decisions, open items

Living notes so a new session (or person) can pick up where the last one left off. `CLAUDE.md` holds the rules; this file holds the state. Update it when something here changes.

_Last updated: December 2, 2026._

## Status

- All work through pull request #21 is merged into `main`. **Pushing to GitHub doesn't update the live site** — it changes only when the commissioner publishes through Perplexity Computer. Check with the commissioner what has been published before assuming something is live.
- CI (`.github/workflows/ci.yml`) runs type check, 128 tests and the build on every pull request. GitHub doesn't block merges on it unless branch protection is turned on (repo Settings → Branches).

## Waiting on the commissioner

- **Run the Lock of the Week migration, then publish** (branch `feature/per-game-point-values`, not pushed yet). The three `alter table ... add column if not exists` statements at the end of `supabase_migration.sql` add `weeks.upset_pick_enabled`, `weeks.lock_of_week_enabled` and `picks.is_lock`. Run them in Supabase before publishing. Then turn on **Lock of the Week** per week in Admin → week → Week settings. New weeks created automatically from the previous one do **not** copy these switches (upset on, lock off): set them each week.
- **Player props: run `supabase_migration_props.sql`, then `script/seed-week14-props.sql`** (both by hand in the Supabase SQL editor; neither has been run). The first adds `weeks.prop_lock_time` and the `props` / `prop_picks` tables (with RLS on, like `supabase_rls_lockdown.sql`; the lockdown script now lists them too). The seed adds the five Week 14 props (1 point each, FanDuel lines checked Dec 2, 2026 8:30am ET) and looks up the week and games by name; check that every prop found its game (query at the bottom of the file). Week 14's props lock at the earliest selected kickoff (expected Fri Dec 4, 6:00 PM ET, Jacksonville State @ Liberty) unless an admin sets Props lock time on the week page.
- **Per-game point values are not in the code yet.** The branch name says per-game point values, but nothing like it exists on `main` or this branch. Lock scoring uses `gamePointValue(game)` in `shared/outcome.ts`: `game.pointValue` if set, else 2 for a money game, else 1. `Game.pointValue` is an optional field that is **not stored in the database or imported from anywhere**, so in production every base is 1 (a lock win is +2, a loss -1) until that feature lands and fills it in. Tests set `pointValue` directly (e.g. 3 for a Power 4 game).

- **Lock down Supabase, in this order.** The code prefers `SUPABASE_SERVICE_ROLE_KEY`, then the host's credential relay (`CUSTOM_CRED_*_URL` + `CUSTOM_CRED_*_PROXY_AUTH_KEY`, how pplx.app actually delivers the saved secret key to a published app), and, until one of those is usable, keeps using the anon key and logs `still using the public anon key` every 15 minutes. That fallback is what keeps a publish from taking the site down. Do not run `supabase_rls_lockdown.sql` until `GET /api/admin/db-key-status` reports `service_role` or `relay` (an admin can check from the site instead of reading sandbox logs). Step-by-step is in the pull request. After the SQL has been run, local `.env` needs the same secret key or `npm run dev` cannot read the database.
- **Publish** the latest `main` through Perplexity.
- **Forgot password** is off until these are set on the host: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM`, `APP_URL`, `RESET_TOKEN_SECRET` (see `.env.example`; Gmail steps in the README).
- **Optional:** turn on branch protection so a failing check blocks merging.
- **Hosting decision:** moving to Render (~$7/month) or Railway (~$5/month) would deploy automatically on merge and drop the Perplexity step. The app needs an always-on server (auto-grade job, in-memory caches), so no free sleeping tiers or serverless hosts. Not started.

## Not yet verified against the live site

- **Geist styling refresh** (branch `claude/geist-styling`): checked only on the login page and an empty dashboard with mocked data. After publishing, look over picks, grid, standings, stats and admin in light and dark mode for any colors that read poorly against the new neutral palette.

ESPN is blocked from the dev environment, so these were tested only with stubbed data. Check them after the first real run:

- **Automatic next-week setup and Import from ESPN** (`server/schedule.ts`): first real run is after week 8 is fully graded. Check that week 9 appears in Setup with sensible spreads, favorites and TV.
- **Team logos** (`server/teams.ts`): if a team shows no logo, its name doesn't match ESPN's; add the spelling to `TEAM_ALIASES` in `server/scores.ts`.
- **Scoring unranked games:** score checks now request every FBS game (`groups=80`). Confirm unranked slate games grade automatically.

## Decisions and trade-offs

- **Player props** (Dec 2): tables `props` and `prop_picks` (plain foreign keys, no cascade deletes). All props in a week lock at one time (`propLockMs`): admin `weeks.prop_lock_time`, else earliest kickoff of the selected games, else the pick deadline; capped at the pick deadline because the week itself is closed then (an admin can set an earlier time but not a later one; a later one is silently capped). A prop's game is only context, and deleting a game detaches it. Picks save one at a time (`POST /api/props/:id/pick`); there is no batch endpoint because the page saves each Over/Under tap immediately. Graded only by the admin entering the actual stat; the week can be marked graded by auto-grade while props are still pending, and props can be graded or corrected afterwards (picks are recomputed each time; a clear entry returns them to ungraded). Push stores `is_correct = false`, `points_earned = 0`, like game pushes. Prop points are in weekly points, standings, season stats (with a separate `props` W-L-P record and points; the overall/ATS/SU records stay game-only), grid totals and admin weekly winners. Not done: props in the grid PDF, live projection (props have no live score), LeagueLeaders. Others' prop picks reach the grid only after the props lock. Earlier weeks have no props, so their payloads only gain empty prop lists.

- **Lock of the Week and week settings** (Dec 2): see the rules in `CLAUDE.md` and `security_review_lock_of_week.md`. Scoring is in `gradeCompletedGames` (`pickPoints` in `shared/outcome.ts`); a lock is `picks.is_lock`; endpoints are `POST`/`DELETE /api/weeks/:id/lock-pick`. Money games: `assignMoneyGames` treats the count as 0 in lock weeks, and flipping the lock setting resets `money_games_assigned` so they are redone. Admins can't flip the lock setting once any pick in the week is graded (it would silently re-score finished games on the next grade). Season stats gained a `lock` record (shown on the stats page only for members with a graded lock). Negative points audit: standings, season stats, grid totals/sort, week winners, projection, stats chart (negative bars sit on the baseline), recap and PDF all handle totals below zero; "weekly winner" still requires more than 0 points, as before. The lock's extra visibility rule: only through the grid, which unlocks with the week's picks. Lock picks in the PDF are shaded amber and marked `(LOCK)` because the PDF font has no lock symbol. If the upset pick is off, the Upset column is dropped from the grid and PDF, and pick reminders stop asking for it.

- **One session token per member, shared across devices** (`server/routes.ts` login). Logging in on a new device no longer logs out the others; logout is per device; changing the password (or an admin reset) signs out everywhere. Trade-off: logout doesn't revoke the token server-side. The full fix is a per-device sessions table (needs a migration).
- **Rate limits are keyed by account, never IP** (`server/rate-limit.ts`). Login locks an account after 5 failures in 15 minutes, even for the right password. Trade-off: someone who knows a member's email can keep that account locked; the member gets in via Forgot password or an admin reset. The August pull request #1 (IP-based, by Kevin Harris) was closed in favor of #20; see its comment for why.
- **No database changes** were made by the app itself: logos come from ESPN's teams list in memory, reset links are signed (no table), stats are computed from graded picks. `supabase_rls_lockdown.sql` is a hand-run script and has not been applied.
- **Supabase secret key, with a temporary anon fallback** (Nov 25): the server uses `SUPABASE_SERVICE_ROLE_KEY` (`sb_secret_...` or the legacy `service_role` JWT). A missing, public, or unrecognized value falls back to `SUPABASE_ANON_KEY` and logs an error that repeats every 15 minutes. The fallback is temporary so publishing before the host variable is set does not blank the site, and so a wrong paste (the anon or publishable key) is not sent to Supabase as if it were the secret. New secret keys are sent on the `apikey` header only; PostgREST rejects them on `Authorization`. The key is never logged and is not in the client bundle. The browser and `add_members.py` only call `/api/...`. There are no views and no `.rpc()` calls. Enabling RLS with no policies is safe for the server because `service_role` has `BYPASSRLS` and keeps its table grants; the lockdown script also revokes anon/authenticated table, sequence, and `rls_auto_enable()` execute privileges (including `PUBLIC`, because that grant is what still lets anon execute the function).
- **Website credential relay** (Nov 25): pplx.app cannot inject a saved custom credential as a plain `SUPABASE_SERVICE_ROLE_KEY` env var (a raw value passed at publish time is just a string, and the platform never exposes the secret itself to the assistant). What it does inject, when the credential is attached to the publish, is `CUSTOM_CRED_<HOST>_URL` and `CUSTOM_CRED_<HOST>_PROXY_AUTH_KEY`. The server now resolves the connection in order: valid `SUPABASE_SERVICE_ROLE_KEY` → relay pair → anon fallback. In relay mode the Supabase client points at the relay URL and a fetch wrapper sends the proxy token as `x-api-key` and drops `Authorization` (the relay swaps in the real secret key upstream; a leftover bearer token would make PostgREST reject opaque keys). `GET /api/admin/db-key-status` tells the commissioner which source is live without exposing any key material, so the lockdown go/no-go check no longer depends on sandbox logs. If several relay pairs are present and none unambiguously names this project's host, the relay is ignored (never guess which host's relay to send database traffic to).
- **Per-device preferences use `__Host-` cookies** (theme, install-banner dismissal), never browser storage.
- **Home-screen app has no service worker or offline mode** (would need on-device storage).
- **The league split ("how you compare")** is only shown for games past kickoff, so it can't influence picks.
- **Next.js look, not Next.js itself** (Oct 31): the site borrows the Geist/Vercel visual style (fonts, neutral palette, thin borders) but stays on Vite + Express. A Next.js migration would mean rewriting routing and data fetching, and it is unclear whether pplx.app can host a Next.js server. Revisit only in the off-season.
- **Pick colors on This Week** (Oct 31): the picked team is green when won, red when lost, grey on a spread push and blue until decided (`pickResult` in `shared/outcome.ts`). Ungraded final scores use the unofficial result; in-progress games stay blue and the "winning/losing" text line shows the live state.
- **Games are listed by kickoff time** (Nov 4): `listGamesByWeek` sorts by `kickoff`, then `sort_order` (ESPN import order). The money-game tiebreak between equally split games still uses `sort_order`, so it is unchanged.
- **Live Cristo-Ball points count in season totals** (Nov 21): pull request #27 added live Cristo-Ball points (scored against the actuals saved so far) as display-only; they now also count in Total and rank until the final grade, which then replaces them with the official points. Admins should save actual results as questions are decided.
- **Header stays dark in light mode** so the iPhone home-screen status bar (`black-translucent`, white text) stays readable.
- **Grading waits for the pick deadline** because money games are assigned when picks lock.

## Testing notes

- Tests use `tests/fake-storage.ts` (in-memory Supabase stand-in) and stub `fetch`; they never touch the real database or ESPN.
- For UI checks, run the production build (`npm run build`, then `NODE_ENV=production AUTO_GRADE=off PORT=5055 node dist/index.cjs`) and drive it with Playwright, mocking `/api/**` and aborting Google Fonts/Fontshare requests (they're blocked in the dev environment and stall page load). Stop servers by PID: the app binds with `reusePort`, so leftover servers on the same port answer requests at random.
- Local dev writes to the production database. `AUTO_GRADE` is off locally by default; keep it that way.

## Backlog (ideas, not started)

- Pick reminders and a “7 of 12 picked” progress bar.
- Per-device sessions table (revocable logout, hashed tokens).
- Admin status panel: last ESPN fetch, last auto-grade run, teams without a logo match.
- A separate test Supabase project with fake data.
- End-of-season page: champion, final standings, Cristo-Ball reveal, season archive.
- An “open the week” checklist on the admin week page.

# Pre-Publish Security Review — History Tab

**Scope:** Branch `feature/historical-tab`. New: `shared/history.ts`, `client/src/pages/history.tsx`, `supabase_migration_history.sql`, `script/seed-history.sql`. Changed: `server/storage.ts` (five read-only list methods), `server/routes.ts`, `server/cache.ts`, `client/src/App.tsx`, `client/src/components/AppShell.tsx`, tests, docs. No new dependencies.

## What changed

- New endpoint `GET /api/history` (`requireAuth`, same as `/api/standings`). Read-only: champions by year, all-time totals, per-season final standings and weekly records, computed from five new tables plus the current season's graded weekly points from `computeStandings`.
- Cached 5 minutes under the `standings:` prefix (grading also refreshes it).
- New page `/history` (Protected) and a "History" nav item.
- Five new tables, created by a hand-run migration with RLS enabled and **no policies**, and anon/authenticated privileges revoked, matching the existing lockdown. The migration enables RLS itself; the tables are not added to `supabase_rls_lockdown.sql`, which would fail where this migration has not been run.

## Findings

1. **No write paths.** No POST/PUT/DELETE routes, no admin UI. Storage methods are `select` only. The SQL files are never run by the app.
2. **Access.** Only the server reads the tables (service key). The browser never talks to Supabase. Members must be logged in to see the data.
3. **Missing tables.** A missing table (`42P01`, `PGRST205`, schema-cache errors) yields empty lists and `available:false`, not a 500 or an error leak. Other Supabase errors still throw as elsewhere.
4. **Data exposed.** Display names, points, ranks, payouts and ids of former players, which is league-internal history. Response carries no emails, password hashes or tokens (test asserts this). `user_id` is used server side to match names and is not returned.
5. **Injection / XSS.** No user input reaches queries (no parameters). All text renders through React; no `dangerouslySetInnerHTML`.
6. **Client storage.** None added; no `localStorage`, `sessionStorage`, `indexedDB` or cookies.
7. **Resilience.** The current-season lookup is wrapped in try/catch so a failure there cannot break the tab. Load is one pass over small tables plus the existing standings computation, cached and coalesced.

## Conclusion

One authenticated, read-only endpoint over league-internal historical data. **Cleared to publish after the migration and seed are run by hand.**

## Addendum: top-5 Hall of Fame, career finishes, mobile table scrolling

No new endpoints, tables, writes or secrets. `GET /api/history` (same auth) returns two more derived fields (`topFive` per season, `finishLeaders`/`finishNote`) built from the same historical rows already exposed in the archive; no emails, hashes or user ids are added. Client changes are presentational (a scroll container with a fade and hint); no browser storage is used.

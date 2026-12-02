# Pre-Publish Security Review — Lock of the Week and week-level settings

**Scope:** Branch `feature/per-game-point-values`. Files touched: `server/routes.ts`, `server/scoring.ts`, `server/storage.ts`, `shared/schema.ts`, `shared/outcome.ts`, `supabase_migration.sql`, the picks/grid/stats/admin client pages and `grid-pdf.ts`, plus tests. No new dependencies.

## What changed

- Two per-week settings (`weeks.upset_pick_enabled`, default true; `weeks.lock_of_week_enabled`, default false), editable by admins through `PATCH /api/admin/weeks/:id`.
- Lock of the Week: `picks.is_lock` (default false). A member marks one saved pick per week as their lock. A correct lock scores double the game's base points, a wrong one loses the base, a push scores 0. Scoring only reads `is_lock` in weeks with the feature on, so earlier weeks grade as before.
- A lock week has no money games.
- A lost lock makes `points_earned` negative. Totals, standings, stats, grid, projection and PDF were audited for that.

## New and changed endpoints

| Route | Auth | Validation | Rate limiting | Ownership |
|---|---|---|---|---|
| `POST /api/weeks/:id/lock-pick` | `requireAuth` | Zod `{ gameId: int }`; week must exist, have the feature on, be `open` and before its deadline; game must be on this week's slate and not kicked off; the member must already have a pick on it | Per-member request and write limits inside `requireAuth` | Looks up the pick by the session's user id, never an id from the request, so one member cannot lock (or read) another's pick |
| `DELETE /api/weeks/:id/lock-pick` | `requireAuth` | Same week checks; no body | Same | Same |
| `POST /api/weeks/:id/upset-pick` | unchanged | New early rejection (400) when the week has the bonus pick off | unchanged | unchanged |
| `PATCH /api/admin/weeks/:id` | `requireAdmin` | Zod adds two optional booleans; changing the lock setting is refused (409) once any pick in the week is graded | Admin limits | n/a |

## Findings

1. **Freeze rule.** A lock can be set, moved or cleared only while the week is open and both the game involved and the game of any existing lock have not kicked off. A member cannot move a lock off a game that is going badly. Changing the team on a locked game does not touch the lock: `upsertPick` writes only its own columns.
2. **Visibility.** The lock appears only in the member's own dashboard payload, and in the grid payload, which the server only serves once the week's picks are locked (the same rule as the picks themselves). The grid now also carries `pointsEarned` per pick; that is derived from public results and shown only after the lock.
3. **Integrity of "one lock".** `setPickLock` clears the old lock before setting the new one, so a failure partway leaves none, not two. There is no database constraint (picks has no week column), so the rule is enforced in code.
4. **Settings can't be flipped under graded picks.** Grading reads the week's settings each run. Turning Lock of the Week on or off after grading started would re-score finished games differently, so the admin route rejects it. Changing it also resets `money_games_assigned` so money games are redone (none in a lock week).
5. **Rollout order.** The migration adds the columns with safe defaults; run it before publishing. Code reads the settings as `=== false` / `=== true`, so a database without the columns behaves like the old rules instead of failing, but admins cannot save the new settings until it is run.
6. **No injection or storage risk.** Team names render as React text. No browser storage added. Secrets and key handling untouched.

## Testing

`npm run check`, `npm test` (143 tests, including lock win/loss on 3- and 2-point games, push, non-lock and legacy weeks, negative standings and stats, every lock-endpoint rule, upset rejection, money games in lock weeks) and `npm run build` pass. Not tested against the live site or a real Supabase database.

## Addendum — player props and the week prop lock time

**New tables:** `props` and `prop_picks` (plain foreign keys, no cascades), RLS enabled in `supabase_migration_props.sql` and `supabase_rls_lockdown.sql` the same way as every other league table (no policies, anon/authenticated revoked). New column `weeks.prop_lock_time`.

| Route | Auth | Validation | Rate limiting | Ownership / rules |
|---|---|---|---|---|
| `POST /api/props/:id/pick` | `requireAuth` | Zod `selection` is `over` or `under`; prop must exist | Per-member limits in `requireAuth` | Writes only for the session's own user id. Rejected (403) unless the week is `open` and now is before the effective prop lock time (never after the pick deadline) |
| `POST /api/admin/weeks/:id/props` | `requireAdmin` | Zod `insertPropSchema` (trimmed, bounded strings, finite line, integer points 1-20); the optional game must belong to the same week | Admin limits | n/a |
| `PATCH /api/admin/props/:id` | `requireAdmin` | Partial of the same schema; regrades if the prop already has a result | Admin limits | n/a |
| `DELETE /api/admin/props/:id` | `requireAdmin` | Refused (409) when any member has picked it | Admin limits | n/a |
| `POST /api/admin/props/:id/result` | `requireAdmin` | Zod: finite number, or null to clear | Admin limits | Sets result and recomputes every pick |
| `PATCH /api/admin/weeks/:id` | `requireAdmin` | Adds `propLockTime`: parseable date string or null | Admin limits | n/a |

Findings: (1) All props lock together at one time, so a member can't wait to pick a prop whose game is later with information from earlier games; the time can't be later than the pick deadline. (2) Other members' prop picks are only returned by the grid after the props lock. (3) Props are a separate table, so the Lock of the Week endpoint (which only accepts game ids on the slate) can't reach them and their points are never doubled. (4) Grading is admin-only, idempotent, and never run by auto-grade. (5) Prop text renders as React text; no new browser storage. (6) Run `supabase_migration_props.sql` before publishing; without it the dashboard and admin week page would error on the missing tables.

## Addendum — per-game point values and admin pick type

**Changed route:** `PATCH /api/admin/games/:id` (still `requireAdmin`, Zod-validated, admin rate limits). New optional fields: `pointValue` (integer 1-10 or null; anything else is a 400) and `pickType` (`"SU"` or `"ATS"`). The database also enforces `point_value` between 1 and 10 (check constraint), so a bad value can't be stored even if the route were bypassed. No new endpoints. Member-facing responses only gain `pointValue` on games, which members already see.

Findings: (1) Only admins can change a game's points or type; members can't influence scoring. (2) An explicit `pickType` is honored; otherwise a spread edit recomputes it, except an ATS game with a point value stays ATS, so a hand-set ATS slate isn't flipped by a later line edit or ESPN refresh. (3) Values or types changed after grading don't alter stored points until the next grade run, which recomputes every final game, so admins should avoid editing graded games. (4) `script/seed-week14-games.sql` is a hand-run script of fixed updates (no user input, no secrets). (5) Run `supabase_migration_point_value.sql` before publishing; the column is read with `select *`, so before it exists the app simply treats games as the old rule, but saving a point value would fail.

## Conclusion

Small, authenticated, per-member endpoints that follow the existing pick and upset-pick patterns; no change to earlier weeks' behavior. **Cleared to publish after both migrations are run (`supabase_migration.sql` additions, or the standalone `supabase_migration_props.sql`).**

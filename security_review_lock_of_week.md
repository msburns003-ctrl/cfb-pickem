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

`npm run check`, `npm test` (110 tests, including lock win/loss on 3- and 2-point games, push, non-lock and legacy weeks, negative standings and stats, every lock-endpoint rule, upset rejection, money games in lock weeks) and `npm run build` pass. Not tested against the live site or a real Supabase database.

## Conclusion

Small, authenticated, per-member endpoints that follow the existing pick and upset-pick patterns; no change to earlier weeks' behavior. **Cleared to publish after the migration is run.**

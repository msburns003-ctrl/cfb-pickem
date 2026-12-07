# Pre-Publish Security Review — Wager games (Army–Navy)

**Scope:** Branch `wager-pick`. Files touched: `server/routes.ts`, `server/scoring.ts`, `server/storage.ts`, `shared/schema.ts`, `shared/outcome.ts`, `supabase_migration_wager.sql`, the picks/grid/admin client pages and `grid-pdf.ts`, plus tests. No new dependencies.

## What changed

- `games.is_wager_game` (boolean, default false) and `picks.wager` (integer, null, check 1–5). Both additive, so the code that is live today keeps working.
- On a wager game a member risks 1–5 points: right scores +wager, wrong scores −wager, a push or no pick scores 0. Grading, live projection, standings, stats and the grid all read the same `pointsEarned`, which can be negative (already true for a lost Lock of the Week).
- Admins mark a game as a wager game from the week page. That forces against-the-spread and clears the point value.

## New and changed endpoints

| Route | Auth | Validation | Rate limiting | Ownership |
|---|---|---|---|---|
| `POST /api/weeks/:id/wager` | `requireAuth` | `gameId` integer; wager must be a whole number 1–5 (rejects 0, 6, 2.5, strings, null); game on this week's slate and a wager game; week `open`, before the pick deadline and before the game's kickoff; the member must already have a pick on the game | Per-member limits inside `requireAuth` | Updates `picks` by the session's user id and the game id only (one `UPDATE ... WHERE game_id AND user_id`), never a pick id or user id from the request |
| `POST /api/weeks/:id/lock-pick` | unchanged | New 400 when the game is a wager game | unchanged | unchanged |
| `PATCH /api/admin/games/:id` | `requireAdmin` | Zod adds optional boolean `isWagerGame`; changing it is refused (409) once any pick on the game is graded | Admin limits | n/a |
| `POST /api/weeks/:id/picks` and `/picks/batch` | unchanged | unchanged. They never write `wager`, so a team change keeps it | unchanged | unchanged |

## Findings

1. **Edits after the deadline.** The wager follows the pick's lock exactly: no change once the week isn't open, the pick deadline passed or the game kicked off. Tested.
2. **Visibility.** Wagers appear in the member's own dashboard payload and in the grid payload, which the server only serves once picks are locked (same rule as the picks).
3. **Database range.** The 1–5 range is enforced in code and by a check constraint, so a bad write can't land even if code is bypassed.
4. **Row level security.** No new tables. `games` and `picks` already have RLS on with no policies and no anon/authenticated grants (`supabase_rls_lockdown.sql`); new columns inherit that. Verified on the live project after applying the migration.
5. **Regrade safety.** Flipping wager mode after picks are graded would re-score them differently the next time the week is graded, so the admin route rejects it.
6. **No injection or storage risk.** Values render as React text. No browser storage added. Secrets and key handling untouched.

## Testing

`tests/wager.test.ts`: helpers, grading (cover vs. winner, missing wager, push, lock/money ignored), standings and stats with negative points, projection, endpoint validation and locks, grid output, admin flag. Full suite, `npm run check` and `npm run build` pass.

# Pre-Publish Security Review — Playoff side pot

**Scope:** Branch `cursor/playoff-side-pot-cf65`. Files touched: `server/routes.ts`, `server/storage.ts`, `server/cache.ts`, `shared/schema.ts`, `shared/playoff.ts`, `supabase_migration_playoff.sql`, `supabase_migration.sql`, `supabase_rls_lockdown.sql`, the standings page, the admin week and members pages, and tests. No new dependencies. Grading and season-standings math are unchanged.

## What changed

- `weeks.is_playoff` (boolean, not null, default false). Existing weeks stay regular weeks. The flag only decides which graded game picks are summed for the side pot. `gradeCompletedGames` does not read it, so a playoff week's points still land in season standings the same way every other week does.
- `playoff_pot_entries` (user, season, paid). One row per member per season. No row means not in the pot. Deleting a member removes their row (`on delete cascade`).
- The pot is $300 plus $30 times the number of members marked paid for the current season. The current pot leader is the paid member (or members, on a tie) with the most playoff points.
- Playoff points are `picks.points_earned` on games in playoff weeks of the current season. Upset picks and player props are not in the pot. They still count in season standings.

## New and changed endpoints

| Route | Auth | Validation | Rate limiting | Ownership |
|---|---|---|---|---|
| `GET /api/playoff/standings` | `requireAuth` | none (no query or body) | Per-member limits inside `requireAuth` | Read only. Returns every member's name, playoff points, correct-pick count and paid flag. No password hash, token, or email |
| `PATCH /api/admin/members/:id` | `requireAdmin` (unchanged) | Zod adds optional boolean `playoffPotPaid`. Any other type is 400. The flag is not written onto `users` | Admin limits | Updates `playoff_pot_entries` for the current season and that member id only |
| `PATCH /api/admin/weeks/:id` | `requireAdmin` (unchanged) | Zod adds optional boolean `isPlayoff` | Admin limits | Sets the flag on that week. Does not regrade |
| `GET /api/admin/members` | `requireAdmin` (unchanged) | none | Admin limits | Adds `playoffPotPaid` for the current season |

A member who calls the admin patch gets 403 and no row is written. There is no member-facing route that can set the flag.

## Findings

1. **Buy-in is admin-only.** The paid flag is accepted only by `requireAdmin`. Tested: a logged-in member gets 403, a logged-out caller gets 401, a non-boolean gets 400, and an admin toggle is what changes the pot.
2. **Visibility.** The standings route shows the same members season standings show, including someone hidden from the weekly grid. Paid or not is league information, same as weekly payouts. It is not sent on the login payload.
3. **Row level security.** The new table is created with RLS on, no policies, and no grants for `anon` or `authenticated`, matching the other league tables. `weeks.is_playoff` inherits the lockdown already on `weeks`. `supabase_rls_lockdown.sql` lists the new table so a later lockdown run covers it. The server still uses the secret key, which bypasses RLS.
4. **Missing migration.** Before the SQL is run, listing the pot returns nobody paid (the standings page still loads, pot = $300) and an admin toggle answers 503 asking for the migration, instead of writing a guessed column.
5. **No injection or storage risk.** Names and totals render as React text. No browser storage added. Secrets and key handling untouched. The response cache key sits under the standings prefix, so grading and admin writes drop it.

## Testing

`tests/playoff.test.ts`: pot math, which picks count, ties, the paid leader versus an unpaid higher score, login required, admin-only toggles, and season standings still including playoff points. Full suite, `npm run check` and `npm run build` pass.

## Before publishing

Run `supabase_migration_playoff.sql` in the Supabase SQL editor first. Then mark each playoff week and each paid member in Admin. See the pull request for the steps.

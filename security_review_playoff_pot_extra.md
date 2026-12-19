# Pre-Publish Security Review — Playoff side pot extra contributions

**Scope:** Branch `cursor/playoff-pot-extra-dcc1`. Files touched: `shared/playoff.ts`, `shared/schema.ts`, `server/storage.ts`, `server/routes.ts`, `client/src/pages/admin/members.tsx`, `client/src/components/PlayoffStandings.tsx`, `supabase_migration_playoff_extra.sql`, `supabase_migration_playoff.sql`, `supabase_migration.sql`, tests, and notes. No new dependencies. Auth, grading, and season-standings math are unchanged.

## What changed

- `playoff_pot_entries.extra_amount` (integer, not null, default 0, check `>= 0`). Extra whole dollars a member added on top of the $30 buy-in. Existing rows stay at 0, so the live pot total is unchanged until an admin records an extra.
- The pot total is `$300 + $30 × paid members + sum(extra_amount)` for the current season.
- Admin → Members can set the extra next to the existing playoff pot toggle. Playoff Standings shows the new total, and includes extras in the breakdown only when that sum is above $0.
- Saving a buy-in or an extra invalidates the standings cache so the Playoff tab picks up the new total.

## New and changed endpoints

| Route | Auth | Validation | Rate limiting | Ownership |
|---|---|---|---|---|
| `GET /api/playoff/standings` | `requireAuth` (unchanged) | none | Per-member limits inside `requireAuth` | Read only. Adds `pot.extraTotal`. Still no password hash, token, or email |
| `PATCH /api/admin/members/:id` | `requireAdmin` (unchanged) | Zod adds optional `playoffPotExtra`: integer, `>= 0`. Negative, fractional, or string values are 400 | Admin limits | Updates `playoff_pot_entries.extra_amount` for the current season and that member id only |
| `GET /api/admin/members` | `requireAdmin` (unchanged) | none | Admin limits | Adds `playoffPotExtra` for the current season |

A member who calls the admin patch gets 403 and no row is written. There is no member-facing route that can set the extra.

## Findings

1. **Extras are admin-only.** The amount is accepted only by `requireAdmin`. Tested: a logged-in member gets 403, a logged-out caller gets 401, a negative, fractional, or string value gets 400, and an admin write is what changes the pot.
2. **Visibility.** Playoff standings already showed the pot total and who paid in. The extra sum is the same kind of league money information. Per-member extras are returned on the admin members list, not on the public standings rows.
3. **Row level security.** The new column sits on `playoff_pot_entries`, which already has RLS on, no policies, and no grants for `anon` or `authenticated`. The migration re-asserts that lockdown. The server still uses the secret key, which bypasses RLS.
4. **Missing migration.** Before the SQL is run, listing extras reads as $0 (the standings page still loads) and an admin extra save answers 503 asking for the migration, instead of writing a guessed column. The existing paid toggle still works because it does not write `extra_amount`.
5. **No injection or storage risk.** Amounts render as React text. No browser storage added. Secrets and key handling untouched.

## Testing

`tests/playoff.test.ts`: pot math with extras, $0 default, invalid extras ignored in the pure total, admin-only extra writes, validation of negative / non-integer / string amounts, extras surviving a paid-flag clear, last season's extra not counting, and season standings unchanged. Full suite, `npm run check` and `npm run build` pass.

## Before publishing

Run `supabase_migration_playoff_extra.sql` in the Supabase SQL editor first. Then record extras in Admin → Members. See the pull request for the steps.

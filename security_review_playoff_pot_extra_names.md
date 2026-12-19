# Pre-Publish Security Review — Playoff pot extra contributor names

**Scope:** Branch `cursor/playoff-extra-contributors-1f6d`. Files touched: `shared/playoff.ts`, `client/src/components/PlayoffStandings.tsx`, tests, notes. No new endpoints, schema, dependencies, or admin writes. Auth, grading, and season-standings math are unchanged.

## What changed

- `computePlayoffStandings` / `GET /api/playoff/standings` now return `pot.extraContributors`: each current-season member with `extra_amount > 0`, as `{ userId, name, extraAmount }`. Sorted highest amount first, then alphabetically by name.
- `pot.extraTotal` is still the sum of those extras.
- The Playoff Standings pot line names each extra contributor. With no extras the line is unchanged.

## New and changed endpoints

| Route | Auth | Validation | Rate limiting | Ownership |
|---|---|---|---|---|
| `GET /api/playoff/standings` | `requireAuth` (unchanged) | none | Per-member limits inside `requireAuth` | Read only. Adds `pot.extraContributors` (member id, display name, extra dollars). Still no password hash, token, or email |

No write routes changed. A member still cannot set extras.

## Findings

1. **Auth is unchanged.** The standings route still requires a login. Logged-out callers get 401.
2. **Visibility.** Standings already showed every member's name and who paid in. Extra contributor names and amounts are the same kind of league money information, shown so the pot breakdown can say who added the extra dollars. Emails, hashes, and tokens stay off the payload.
3. **No injection or storage risk.** Names and amounts render as React text. No browser storage added. Secrets and key handling untouched.
4. **Cache.** The standings cache key is unchanged and still sits under the standings prefix, so admin extra writes still drop it.

## Testing

`tests/playoff.test.ts`: no extras, one extra, several extras (sort by amount then name), the breakdown strings, and the standings endpoint returning contributors after admin extra writes. Season standings stay unchanged. Full suite, `npm run check` and `npm run build` pass.

## Before publishing

No new SQL. The extra-amount migration from the previous playoff-pot change still has to be in place for extras to be stored.

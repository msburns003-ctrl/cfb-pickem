# Pre-Publish Security Review — In-progress week on Season standings before the pick deadline

**Scope:** Branch `cursor/standings-partial-week-3381`. Season standings now show an open week as in progress once it has any graded picks, even if the week's `pickDeadline` has not passed. Files touched: `server/scoring.ts` (`weekHasGradedPicks`, `selectCurrentStandingsWeek`), `server/routes.ts` (`GET /api/standings`), `client/src/pages/standings.tsx` (comment only), `tests/standings-current-week.test.ts`. No schema, auth, grading, pick-locking, or dependency changes.

## What changed

- `GET /api/standings` (still `requireAuth`, cached 30s) still returns `currentWeek` for a locked week, or an open week past its pick deadline. It now also returns an open week whose deadline is still in the future when that week already has a graded game pick, upset pick, or prop pick.
- An open week with no graded picks before `pickDeadline` stays hidden, same as before.
- Graded points from those early games were already included in each member's `totalPoints`. The new column only attributes those points to the week. Individual picks are still not listed on this endpoint.
- Rank-change arrows still compare against fully graded weeks only. Playoff standings are a separate endpoint and are unchanged.
- The standings cache is still invalidated by grading, auto-grade, and admin writes (including prop results).

## Findings

1. **Auth unchanged.** The route still requires a member session. Logged-out callers get 401.
2. **No pick list.** The payload still returns week rows, per-member weekly point totals, and season totals. It does not return selected teams, upset teams, or prop over/under choices.
3. **Weekly points before the week lock.** After an early game or prop is graded, members can see each other's points so far for that week. Those points were already visible as a change in season totals. The weekly grid still refuses to serve other members' picks until the week locks (`GET /api/weeks/:id/grid` stays 403 while the week is open and the deadline has not passed).
4. **No new data.** `currentWeek` is the same week row already returned for locked in-progress weeks (label, deadline, status, payout fields).
5. **No client-side storage.** Production bundle verified free of `localStorage`, `sessionStorage` and `indexedDB`.

## Testing

`tests/standings-current-week.test.ts`: graded-pick detection (including 0 and negative points), hiding an open week with no graded picks before the deadline, showing it after a graded game, upset, or prop pick, keeping the post-deadline and locked-week behavior, ignoring setup/graded weeks, preferring the later week when two qualify, matching `weeklyPoints` to `totalPoints`, and rank-change arrows with two graded weeks plus a partial open week. Full suite (224 tests), `npm run check` and `npm run build` pass.

## Conclusion

Display-only change to when an already-authenticated standings response includes the in-progress week. **Cleared to publish.**

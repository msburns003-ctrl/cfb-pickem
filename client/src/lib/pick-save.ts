import type { Pick } from "@shared/schema";

// Game picks on This Week save the moment a team is tapped, through the
// single-game endpoint (the batch endpoint is no longer used by the page).

/** Endpoint and body for saving one game pick. */
export function singlePickRequest(weekId: number, gameId: number, selectedTeam: string) {
  return { method: "POST" as const, url: `/api/weeks/${weekId}/picks`, body: { gameId, selectedTeam } };
}

/**
 * myPicks with `selectedTeam` applied to `gameId`: an existing pick keeps its
 * row (and so its lock); a new one is a placeholder with a temporary negative
 * id until the dashboard refetch brings the real row.
 */
export function withOptimisticPick(myPicks: Pick[], gameId: number, selectedTeam: string, userId: number): Pick[] {
  const nowIso = new Date().toISOString();
  const existing = myPicks.find((p) => p.gameId === gameId);
  if (existing) return myPicks.map((p) => (p === existing ? { ...p, selectedTeam, submittedAt: nowIso } : p));
  return [
    ...myPicks,
    { id: -Date.now() - gameId, gameId, userId, selectedTeam, isCorrect: null, pointsEarned: null, isLock: false, submittedAt: nowIso },
  ];
}

/** Puts one game's pick back to `previous` (or removes it if there was none). */
export function revertPick(myPicks: Pick[], gameId: number, previous: Pick | undefined): Pick[] {
  const rest = myPicks.filter((p) => p.gameId !== gameId);
  return previous ? [...rest, previous] : rest;
}

/**
 * Whether the "Make this my Lock" button is shown for a game. A pick is enough,
 * including one that is still on its way to the server: there is no separate
 * save step.
 */
export function canToggleLock(opts: {
  lockEnabled: boolean;
  weekLocked: boolean;
  kickedOff: boolean;
  lockFrozen: boolean;
  hasPick: boolean;
}): boolean {
  return opts.lockEnabled && !opts.weekLocked && !opts.kickedOff && !opts.lockFrozen && opts.hasPick;
}

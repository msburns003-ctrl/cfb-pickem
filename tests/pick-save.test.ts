import { describe, expect, it } from "vitest";
import { canToggleLock, revertPick, singlePickRequest, withOptimisticPick } from "@/lib/pick-save";
import type { Pick } from "@shared/schema";

const P = (gameId: number, selectedTeam: string, fields: Partial<Pick> = {}): Pick =>
  ({ id: gameId, gameId, userId: 1, selectedTeam, isCorrect: null, pointsEarned: null, isLock: false, submittedAt: "", ...fields }) as Pick;

describe("singlePickRequest", () => {
  it("targets the single-game endpoint, not the batch one", () => {
    expect(singlePickRequest(14, 7, "Texas")).toEqual({
      method: "POST",
      url: "/api/weeks/14/picks",
      body: { gameId: 7, selectedTeam: "Texas" },
    });
  });
});

describe("withOptimisticPick / revertPick", () => {
  it("adds a placeholder pick for a game with none", () => {
    const next = withOptimisticPick([P(1, "A")], 2, "C", 9);
    expect(next).toHaveLength(2);
    expect(next[1]).toMatchObject({ gameId: 2, selectedTeam: "C", userId: 9, isLock: false });
    expect(next[1].id).toBeLessThan(0);
  });

  it("changes the team on an existing pick and keeps its lock", () => {
    const locked = P(2, "C", { isLock: true });
    const next = withOptimisticPick([P(1, "A"), locked], 2, "D", 9);
    expect(next).toHaveLength(2);
    expect(next.find((p) => p.gameId === 2)).toMatchObject({ id: 2, selectedTeam: "D", isLock: true });
  });

  it("does not mutate its input", () => {
    const picks = [P(1, "A")];
    withOptimisticPick(picks, 1, "B", 1);
    expect(picks[0].selectedTeam).toBe("A");
  });

  it("reverts one game and leaves the others alone", () => {
    const picks = withOptimisticPick([P(1, "A"), P(2, "C")], 2, "D", 1);
    expect(revertPick(picks, 2, P(2, "C")).find((p) => p.gameId === 2)?.selectedTeam).toBe("C");
    expect(revertPick(picks, 2, P(2, "C"))).toHaveLength(2);
    const added = withOptimisticPick([P(1, "A")], 3, "E", 1);
    expect(revertPick(added, 3, undefined).map((p) => p.gameId)).toEqual([1]);
  });
});

describe("canToggleLock", () => {
  const open = { lockEnabled: true, weekLocked: false, kickedOff: false, lockFrozen: false, hasPick: true };
  it("shows as soon as a pick exists, saved or just tapped", () => {
    expect(canToggleLock(open)).toBe(true);
    // A game with only an optimistic placeholder counts as having a pick.
    const picks = withOptimisticPick([], 5, "X", 1);
    expect(canToggleLock({ ...open, hasPick: picks.some((p) => p.gameId === 5) })).toBe(true);
  });
  it("hides with no pick, when the feature is off, or once anything has locked", () => {
    expect(canToggleLock({ ...open, hasPick: false })).toBe(false);
    expect(canToggleLock({ ...open, lockEnabled: false })).toBe(false);
    expect(canToggleLock({ ...open, weekLocked: true })).toBe(false);
    expect(canToggleLock({ ...open, kickedOff: true })).toBe(false);
    expect(canToggleLock({ ...open, lockFrozen: true })).toBe(false);
  });
});

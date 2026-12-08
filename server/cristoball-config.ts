import type { CristoBallSeasonQuestionKey } from "@shared/schema";

/**
 * Real-world facts the progress view needs that the database doesn't hold:
 * who is still in the running for the open Cristo-Ball questions. They only
 * affect the "still alive" math and the notes on open questions; they never
 * change anyone's points (those come from the results the admin enters).
 *
 * Update this file as rounds finish (drop eliminated teams from `teams`).
 * Seasons without an entry here rule nothing out.
 */
export interface CristoBallContenders {
  /** Teams still alive for Final Four and national champion picks. */
  teams?: string[];
  /**
   * Bracket branches. Exactly one team from each branch reaches the Final
   * Four, so a player can't collect two picks from the same branch.
   */
  branches?: string[][];
  /** Heisman finalists (full names). */
  heismanFinalists?: string[];
  /** Season answers that are settled in practice but not entered yet. */
  knownSeasonAnswers?: Partial<Record<CristoBallSeasonQuestionKey, boolean>>;
  /** Notes shown on open questions, keyed by item id. */
  notes?: Record<string, string>;
}

export const CRISTO_BALL_CONTENDERS: Record<number, CristoBallContenders> = {
  2026: {
    // 12-team field as seeded Dec 6, 2026. Final Four = the four quarterfinal winners.
    teams: [
      "Georgia", "Utah", "Notre Dame", "Wake Forest", "Texas", "Tennessee",
      "Miami", "BYU", "Indiana", "Texas Tech", "Iowa", "Boise State",
    ],
    branches: [
      ["Georgia", "BYU", "Indiana"],
      ["Utah", "Miami", "Texas Tech"],
      ["Notre Dame", "Tennessee", "Iowa"],
      ["Wake Forest", "Texas", "Boise State"],
    ],
    heismanFinalists: ["Devon Dampier", "Gio Lopez", "Darian Mensah", "Jeremiah Smith"],
    knownSeasonAnswers: { archManningHeisman: false },
    notes: {
      heisman: "Finalists: Dampier, Lopez, Mensah, Smith. Winner announced Sat Dec 12.",
      finalFour: "Set after the quarterfinals (Dec 30 – Jan 1).",
      champion: "National title game Mon Jan 25.",
      archManningHeisman: "Arch Manning isn't a finalist, so this will be a No.",
      nonQbHeisman: "Settled Dec 12. Jeremiah Smith (WR) is the only non-QB finalist.",
      secCfpChampGame: "Settled after the semifinals. Georgia, Tennessee and Texas are still alive.",
      pac12Top25: "Waits on the final AP poll after the title game. Boise State is No. 21 now.",
      mcafeeSuspended: "Open until the season ends.",
    },
  },
};

/** Spellings people typed that plain cleanup can't reach. null = not in the field. */
export const TEAM_ALIASES: Record<string, string | null> = {
  nd: "notre dame",
  osu: "ohio state",
  "miami oh": null,
  "miami ohio": null,
  "miami of ohio": null,
  "texas am": null,
  "texas a m": null,
};

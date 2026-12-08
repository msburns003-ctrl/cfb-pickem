// Response shape for the Cristo-Ball progress view (GET /api/cristoball/progress).
// Types only, so the client can import it without pulling in server code.

export type CristoBallSectionKey = "conference" | "season" | "choice" | "winTotals" | "finalFour" | "champion" | "heisman";

export interface CristoBallPickCount {
  label: string;
  count: number;
  /** True while this answer can still earn points. */
  alive: boolean;
}

export interface CristoBallProgressItem {
  id: string;
  section: CristoBallSectionKey;
  label: string;
  /** Points one correct answer is worth (per slot for the Final Four). */
  points: number;
  /** pending: nothing entered. partial: some Final Four slots entered. decided: done. */
  status: "pending" | "partial" | "decided";
  /** The real answer once decided, e.g. "Georgia" or "Yes". */
  actual: string | null;
  /** Context for open questions, e.g. "Ceremony Sat Dec 12". */
  note: string | null;
  /** Number of questions this item counts as (4 for the Final Four, otherwise 1). */
  slots: number;
  decidedSlots: number;
  /** Decided: how many players got it. */
  correctCount: number | null;
  /** How many players answered. */
  answeredCount: number;
  /** Open questions: how many players picked each option. */
  pickCounts: CristoBallPickCount[] | null;
}

export interface CristoBallProgressSection {
  key: CristoBallSectionKey;
  title: string;
  items: CristoBallProgressItem[];
}

export interface CristoBallOpenPick {
  section: CristoBallSectionKey;
  label: string;
  pick: string;
  alive: boolean;
  /** Points on the line for this pick. */
  points: number;
}

export interface CristoBallProgressPlayer {
  userId: number;
  name: string;
  rank: number;
  points: number;
  /** Points now plus every open question this player can still win. */
  maxPoints: number;
  /** False once the leader's current points are beyond this player's max. */
  aliveForFirst: boolean;
  openPicks: CristoBallOpenPick[];
}

export interface CristoBallProgressResponse {
  seasonYear: number;
  summary: {
    decided: number;
    total: number;
    decidedPoints: number;
    totalPoints: number;
    remainingPoints: number;
    playerCount: number;
    /** Members who haven't turned in an entry. */
    noEntryCount: number;
    aliveForFirstCount: number;
  };
  sections: CristoBallProgressSection[];
  players: CristoBallProgressPlayer[];
}

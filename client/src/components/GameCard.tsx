import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { formatEastern } from "@/lib/time";
import { Tv, Check, X, Coins, Users, Lock, LockOpen } from "lucide-react";
import type { Game, LiveScore, Pick, TeamInfo } from "@shared/schema";
import { TeamLogo } from "@/components/TeamLogo";
import { livePickStatus, pickResult, gamePointValue, wagerOf, WAGER_MAX, WAGER_MIN, type LivePickStatus, type PickResult } from "@shared/outcome";

function teamLabel(team: string, rank: number | null) {
  return rank ? `#${rank} ${team}` : team;
}

const LIVE_STATUS_TEXT: Record<"SU" | "ATS", Record<LivePickStatus, string>> = {
  SU: { winning: "winning", losing: "losing", even: "tied" },
  ATS: { winning: "covering", losing: "not covering", even: "right on the spread" },
};

// Picked team's button: a soft tint, colored border and colored text. Green
// won, red lost, grey push, blue still to be decided. Locked buttons stay
// fully opaque so the color reads.
const PICK_COLORS: Record<PickResult, string> = {
  won: "bg-green-500/10 text-green-700 border-green-600/60 dark:bg-green-500/15 dark:text-green-400 dark:border-green-500/50",
  lost: "bg-red-500/10 text-red-700 border-red-600/60 dark:bg-red-500/15 dark:text-red-400 dark:border-red-500/50",
  push: "bg-zinc-500/10 text-zinc-600 border-zinc-400 dark:bg-zinc-400/10 dark:text-zinc-300 dark:border-zinc-500",
  pending: "bg-blue-500/10 text-blue-700 border-blue-600/60 dark:bg-blue-500/15 dark:text-blue-400 dark:border-blue-500/50",
};

const RESULT_TEXT: Record<Exclude<PickResult, "pending">, string> = {
  won: "text-green-600 dark:text-green-400",
  lost: "text-destructive",
  push: "text-muted-foreground",
};

type Split = { awayCount: number; homeCount: number; totalPicks: number };

// "How you compare" for a game that has kicked off.
function splitText(game: Game, split: Split, pickedTeam: string | null | undefined): string {
  const pct = (n: number) => Math.round((n / split.totalPicks) * 100);
  if (!pickedTeam) {
    return `League split: ${pct(split.awayCount)}% ${game.awayTeam} · ${pct(split.homeCount)}% ${game.homeTeam}`;
  }
  const same = pickedTeam === game.awayTeam ? split.awayCount : split.homeCount;
  const others = Math.max(0, same - 1);
  if (others === 0) return `You're the only one who took ${pickedTeam}`;
  if (pct(same) >= 50) return `You're with ${pct(same)}% of the league (${same} of ${split.totalPicks})`;
  if (pct(same) < 30) return `Only ${others} other${others === 1 ? "" : "s"} took ${pickedTeam}`;
  return `${pct(same)}% of the league took ${pickedTeam} with you`;
}

function formatKickoff(iso: string) {
  return formatEastern(iso, { weekday: "short", hour: "numeric", minute: "2-digit" });
}

interface GameCardProps {
  game: Game;
  pick?: Pick | null;
  selectedTeam?: string | null;
  locked: boolean;
  // True when this game has started but the rest of the week is still open.
  kickedOff?: boolean;
  // Unofficial ESPN score while the game is in progress or awaiting grading.
  live?: LiveScore;
  // Logos and abbreviations keyed by team name (may be empty).
  teamInfo?: Record<string, TeamInfo>;
  // How the league picked this game; only provided once it has kicked off.
  split?: Split;
  onSelect?: (selectedTeam: string) => void;
  // Lock of the Week (only passed in weeks with the feature on). `canToggleLock`
  // is false once picks or this game (or your current lock's game) have locked,
  // or while there is no pick on this game yet.
  lockEnabled?: boolean;
  canToggleLock?: boolean;
  lockPending?: boolean;
  onToggleLock?: () => void;
  // Wager games (game.isWagerGame): the wager picker is shown once there is a
  // pick, and disabled once the pick is locked. `onWager` saves a new wager.
  wagerPending?: boolean;
  onWager?: (wager: number) => void;
}

export function GameCard({ game, pick, selectedTeam, locked, kickedOff, live, teamInfo, split, onSelect, lockEnabled, canToggleLock, lockPending, onToggleLock, wagerPending, onWager }: GameCardProps) {
  const isFavoriteAway = game.favoriteTeam === game.awayTeam;
  // Always show the spread as reference info, even for straight-up games —
  // it just isn't the basis for grading unless pickType is "ATS".
  const awayLine = isFavoriteAway ? `-${game.spread}` : `+${game.spread}`;
  const homeLine = isFavoriteAway ? `+${game.spread}` : `-${game.spread}`;

  const graded = game.status === "final" && pick?.pointsEarned != null;
  const isWager = game.isWagerGame === true;
  // A wager game has no lock and no point value; the wager is the stake.
  const isLock = !isWager && !!lockEnabled && pick?.isLock === true;
  const wager = wagerOf(pick);

  // Before grading, show the saved final score if there is one, else ESPN's.
  const score: LiveScore | undefined = graded
    ? undefined
    : game.status === "final" && game.awayScore != null && game.homeScore != null
      ? { state: "post", awayScore: game.awayScore, homeScore: game.homeScore, detail: "Final" }
      : live;
  const pickStatus =
    score && selectedTeam ? livePickStatus(game, selectedTeam, score.awayScore, score.homeScore) : null;
  const result = pickResult(game, pick, selectedTeam, score?.state === "post" ? score : null);

  return (
    <div className="rounded-lg border border-card-border bg-card p-4" data-testid={`card-game-${game.id}`}>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="whitespace-nowrap">
          {formatKickoff(game.kickoff)}
          {kickedOff && !graded && !score && (
            <span className="ml-1.5 font-medium" data-testid={`text-kicked-off-${game.id}`}>
              · Kicked off, locked
            </span>
          )}
        </span>
        <div className="flex flex-wrap items-center gap-2">
          {game.broadcast && (
            <span className="flex items-center gap-1">
              <Tv className="h-3 w-3" /> {game.broadcast}
            </span>
          )}
          <Badge variant="outline" className="text-[10px]">
            {game.pickType === "ATS" ? "Against the spread" : "Straight up"}
          </Badge>
          {isLock && (
            <Badge className="gap-1 bg-amber-500 text-[10px] text-white hover:bg-amber-500" data-testid={`badge-lock-${game.id}`}>
              <Lock className="h-3 w-3" /> Lock of the Week
            </Badge>
          )}
          {isWager && (
            <Badge className="gap-1 bg-accent text-accent-foreground text-[10px]" data-testid={`badge-wager-${game.id}`}>
              <Coins className="h-3 w-3" /> Wager game · risk {WAGER_MIN}–{WAGER_MAX}
            </Badge>
          )}
          {!isWager && game.pointValue != null && (
            <Badge variant="outline" className="text-[10px]" data-testid={`badge-points-${game.id}`}>
              {game.pointValue} pt{game.pointValue === 1 ? "" : "s"}
            </Badge>
          )}
          {!isWager && game.isMoneyGame && game.pointValue == null && (
            <Badge className="gap-1 bg-accent text-accent-foreground text-[10px]" data-testid={`badge-money-${game.id}`}>
              <Coins className="h-3 w-3" /> Money game · 2pts
            </Badge>
          )}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2">
        {[
          { team: game.awayTeam, rank: game.awayRank, line: awayLine },
          { team: game.homeTeam, rank: game.homeRank, line: homeLine },
        ].map(({ team, rank, line }) => {
          const selected = selectedTeam === team;
          return (
            <Button
              key={team}
              type="button"
              variant={selected ? "default" : "outline"}
              disabled={locked}
              aria-pressed={selected}
              onClick={() => onSelect?.(team)}
              className={cn(
                "h-auto flex-col items-center gap-0.5 py-3 whitespace-normal text-center",
                selected && ["shadow-none disabled:opacity-100", PICK_COLORS[result]],
              )}
              data-testid={`button-pick-${game.id}-${team.replace(/\s/g, "-")}`}
            >
              <TeamLogo info={teamInfo?.[team]} size={28} className="mb-1" />
              <span className="text-sm font-semibold leading-tight">{teamLabel(team, rank)}</span>
              <span className="text-xs opacity-80">{line}</span>
            </Button>
          );
        })}
      </div>

      {graded && pick && (
        <div className="mt-3 flex items-center gap-1.5 text-sm">
          {result === "won" ? (
            <Check className={cn("h-4 w-4", RESULT_TEXT.won)} />
          ) : result === "lost" ? (
            <X className={cn("h-4 w-4", RESULT_TEXT.lost)} />
          ) : null}
          <span className={cn("font-medium", result !== "pending" && RESULT_TEXT[result])}>
            {result === "won"
              ? `+${pick.pointsEarned} point${pick.pointsEarned === 1 ? "" : "s"}`
              : result === "push"
                ? "Push · 0 points"
                : pick.pointsEarned! < 0
                  ? `${pick.pointsEarned} point${pick.pointsEarned === -1 ? "" : "s"}`
                  : "0 points"}
          </span>
          {game.awayScore != null && game.homeScore != null && (
            <span className="text-muted-foreground">
              · Final: {game.awayTeam} {game.awayScore} – {game.homeTeam} {game.homeScore}
            </span>
          )}
        </div>
      )}

      {score && (
        <div className="mt-3 flex flex-col gap-1 text-sm" data-testid={`text-live-score-${game.id}`}>
          <div className="flex flex-wrap items-center gap-x-1.5">
            {score.state === "in" ? (
              <span className="flex items-center gap-1 text-xs font-semibold uppercase text-destructive">
                <span className="h-2 w-2 animate-pulse rounded-full bg-destructive" /> Live
              </span>
            ) : (
              <span className="text-xs font-semibold uppercase text-muted-foreground">Final</span>
            )}
            <span className="font-medium">
              {game.awayTeam} {score.awayScore} – {game.homeTeam} {score.homeScore}
            </span>
            {score.state === "in" && <span className="text-xs text-muted-foreground">· {score.detail}</span>}
          </div>
          {pickStatus && selectedTeam && (
            <span
              className={cn(
                "text-xs font-medium",
                pickStatus === "winning" && "text-green-600 dark:text-green-400",
                pickStatus === "losing" && "text-destructive",
                pickStatus === "even" && "text-muted-foreground",
              )}
              data-testid={`text-live-pick-status-${game.id}`}
            >
              Your pick, {selectedTeam}, is {LIVE_STATUS_TEXT[game.pickType][pickStatus]}
              {score.state === "post" && " · unofficial until the week is graded"}
            </span>
          )}
        </div>
      )}

      {!graded && kickedOff && !selectedTeam && (
        <p className="mt-3 text-xs text-muted-foreground">No pick made before kickoff.</p>
      )}
      {!graded && selectedTeam && !pickStatus && (
        <p className="mt-3 text-xs text-muted-foreground">You picked {selectedTeam}.</p>
      )}
      {isWager && pick && (
        <div className="mt-3 flex flex-col gap-1.5" data-testid={`wager-${game.id}`}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium">Your wager</span>
            <div className="flex gap-1" role="group" aria-label="Wager">
              {Array.from({ length: WAGER_MAX - WAGER_MIN + 1 }, (_, i) => WAGER_MIN + i).map((n) => (
                <Button
                  key={n}
                  type="button"
                  size="sm"
                  variant={wager === n ? "default" : "outline"}
                  className="h-8 w-9 px-0"
                  disabled={locked || wagerPending}
                  aria-pressed={wager === n}
                  onClick={() => wager !== n && onWager?.(n)}
                  data-testid={`button-wager-${game.id}-${n}`}
                >
                  {n}
                </Button>
              ))}
            </div>
          </div>
          <span className="text-xs text-muted-foreground">
            {graded
              ? `You risked ${wager} point${wager === 1 ? "" : "s"}.`
              : `Right: +${wager}. Wrong: -${wager}. Locks at kickoff with your pick.`}
          </span>
        </div>
      )}
      {isWager && !pick && !locked && (
        <p className="mt-3 text-xs text-muted-foreground">
          Pick a side, then choose how many points to risk ({WAGER_MIN}–{WAGER_MAX}). Right adds your wager, wrong subtracts it. No pick scores 0.
        </p>
      )}
      {!isWager && lockEnabled && (isLock || canToggleLock) && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant={isLock ? "default" : "outline"}
            disabled={!canToggleLock || lockPending}
            aria-pressed={isLock}
            onClick={() => onToggleLock?.()}
            data-testid={`button-lock-${game.id}`}
          >
            {isLock ? <Lock className="h-4 w-4" aria-hidden /> : <LockOpen className="h-4 w-4" aria-hidden />}
            {isLock ? "Locked" : "Make this my Lock"}
          </Button>
          <span className="text-xs text-muted-foreground">
            {isLock
              ? `Right: +${2 * gamePointValue(game)}. Wrong: -${gamePointValue(game)}. A push is 0.`
              : "Double points if right, minus the base points if wrong. One per week."}
          </span>
        </div>
      )}
      {split && split.totalPicks > 0 && (
        <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground" data-testid={`text-split-${game.id}`}>
          <Users className="h-3.5 w-3.5 shrink-0" aria-hidden />
          {splitText(game, split, pick?.selectedTeam)}
        </p>
      )}
    </div>
  );
}

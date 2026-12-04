import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatEastern } from "@/lib/time";
import { CountdownTimer } from "@/components/CountdownTimer";
import { Check, Lock, Minus, User, X } from "lucide-react";
import type { Game, Prop, PropPick, PropSelection } from "@shared/schema";

// Over/Under picks on player stat lines. Each prop locks on its own at its
// game's kickoff, capped by the week (the server sends each prop's lockTime;
// the server also enforces it). A locked prop is read-only.
export function PlayerProps({
  props,
  myPicks,
  games,
  fallbackLockTime,
  weekClosed,
  now,
  pendingPropId,
  onPick,
}: {
  props: (Prop & { lockTime?: string })[];
  myPicks: PropPick[];
  games: Game[];
  fallbackLockTime: string;
  weekClosed: boolean;
  now: number;
  pendingPropId: number | null;
  onPick: (propId: number, selection: PropSelection) => void;
}) {
  if (props.length === 0) return null;
  const mine = new Map(myPicks.map((p) => [p.propId, p]));
  const gameById = new Map(games.map((g) => [g.id, g]));
  const lockOf = (prop: { lockTime?: string }) => prop.lockTime ?? fallbackLockTime;
  const isLocked = (prop: { lockTime?: string }) => weekClosed || now >= new Date(lockOf(prop)).getTime();
  const allLocked = props.every(isLocked);
  // The next prop to lock, for the header countdown.
  const nextLock = props
    .filter((p) => !isLocked(p))
    .map(lockOf)
    .sort((a, b) => new Date(a).getTime() - new Date(b).getTime())[0];
  const fmt = (iso: string) => formatEastern(iso, { weekday: "short", hour: "numeric", minute: "2-digit" });

  return (
    <section className="flex flex-col gap-3" data-testid="section-player-props">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <User className="h-4 w-4" aria-hidden /> Player Props
        </h2>
        <span className="text-xs text-muted-foreground" data-testid="text-props-lock">
          {allLocked || !nextLock ? (
            "Props are locked"
          ) : (
            <>
              Each prop locks at its game's kickoff. Next lock in <CountdownTimer deadline={nextLock} /> ({fmt(nextLock)})
            </>
          )}
        </span>
      </div>
      {props.map((prop) => {
        const pick = mine.get(prop.id);
        const game = prop.gameId != null ? gameById.get(prop.gameId) : undefined;
        const graded = prop.result !== "pending" && pick?.pointsEarned != null;
        const pushed = prop.result === "push";
        const locked = isLocked(prop);
        return (
          <div key={prop.id} className="rounded-lg border border-card-border bg-card p-4" data-testid={`card-prop-${prop.id}`}>
            <div className="mb-3 flex flex-wrap items-start justify-between gap-2">
              <div>
                <p className="text-sm font-semibold">
                  {prop.playerName}
                  {prop.team && <span className="font-normal text-muted-foreground"> ({prop.team})</span>}
                </p>
                <p className="text-xs text-muted-foreground">
                  {prop.statLabel}
                  {game && ` · ${game.awayTeam} @ ${game.homeTeam}`}
                </p>
              </div>
              <div className="flex flex-col items-end gap-1">
                <Badge variant="outline" className="text-[10px]">
                  {prop.points} pt{prop.points === 1 ? "" : "s"}
                </Badge>
                <span className="text-[11px] text-muted-foreground" data-testid={`text-prop-lock-${prop.id}`}>
                  {locked ? (
                    <span className="inline-flex items-center gap-1">
                      <Lock className="h-3 w-3" aria-hidden /> Locked
                    </span>
                  ) : (
                    `Locks ${fmt(lockOf(prop))}`
                  )}
                </span>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {(["over", "under"] as const).map((side) => {
                const selected = pick?.selection === side;
                const won = graded && selected && pick?.isCorrect === true;
                const lost = graded && selected && pick?.isCorrect === false && !pushed;
                return (
                  <Button
                    key={side}
                    type="button"
                    variant={selected ? "default" : "outline"}
                    disabled={locked || pendingPropId === prop.id}
                    aria-pressed={selected}
                    onClick={() => onPick(prop.id, side)}
                    className={cn(
                      "h-auto flex-col gap-0.5 py-3 disabled:opacity-100",
                      selected && !graded && "border-blue-600/60 bg-blue-500/10 text-blue-700 shadow-none dark:border-blue-500/50 dark:bg-blue-500/15 dark:text-blue-400",
                      won && "border-green-600/60 bg-green-500/10 text-green-700 dark:text-green-400",
                      lost && "border-red-600/60 bg-red-500/10 text-red-700 dark:text-red-400",
                      selected && pushed && "border-zinc-400 bg-zinc-500/10 text-zinc-600 dark:text-zinc-300",
                    )}
                    data-testid={`button-prop-${prop.id}-${side}`}
                  >
                    <span className="text-sm font-semibold capitalize">{side}</span>
                    <span className="text-xs opacity-80">{prop.line}</span>
                  </Button>
                );
              })}
            </div>
            {graded && pick && (
              <p className="mt-3 flex flex-wrap items-center gap-1.5 text-sm" data-testid={`text-prop-result-${prop.id}`}>
                {pushed ? (
                  <Minus className="h-4 w-4 text-muted-foreground" aria-hidden />
                ) : pick.isCorrect ? (
                  <Check className="h-4 w-4 text-green-600 dark:text-green-400" aria-hidden />
                ) : (
                  <X className="h-4 w-4 text-destructive" aria-hidden />
                )}
                <span className={cn("font-medium", pushed ? "text-muted-foreground" : pick.isCorrect ? "text-green-600 dark:text-green-400" : "text-destructive")}>
                  {pushed ? "Push · 0 points" : pick.isCorrect ? `+${pick.pointsEarned} point${pick.pointsEarned === 1 ? "" : "s"}` : "0 points"}
                </span>
                <span className="text-muted-foreground">· Actual: {prop.actualValue}</span>
              </p>
            )}
            {!graded && prop.result !== "pending" && (
              <p className="mt-3 text-xs text-muted-foreground">Actual: {prop.actualValue} ({prop.result}). No pick made.</p>
            )}
            {!pick && !locked && <p className="mt-3 text-xs text-muted-foreground">No pick yet.</p>}
            {!pick && locked && prop.result === "pending" && <p className="mt-3 text-xs text-muted-foreground">No pick made before the lock.</p>}
          </div>
        );
      })}
    </section>
  );
}

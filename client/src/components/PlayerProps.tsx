import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { formatEastern } from "@/lib/time";
import { CountdownTimer } from "@/components/CountdownTimer";
import { Check, Minus, User, X } from "lucide-react";
import type { Game, Prop, PropPick, PropSelection } from "@shared/schema";

// Over/Under picks on player stat lines. Every prop in the week locks
// together at one time (the server's effective prop lock time).
export function PlayerProps({
  props,
  myPicks,
  games,
  lockTime,
  locked,
  pendingPropId,
  onPick,
}: {
  props: Prop[];
  myPicks: PropPick[];
  games: Game[];
  lockTime: string;
  locked: boolean;
  pendingPropId: number | null;
  onPick: (propId: number, selection: PropSelection) => void;
}) {
  if (props.length === 0) return null;
  const mine = new Map(myPicks.map((p) => [p.propId, p]));
  const gameById = new Map(games.map((g) => [g.id, g]));

  return (
    <section className="flex flex-col gap-3" data-testid="section-player-props">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold">
          <User className="h-4 w-4" aria-hidden /> Player Props
        </h2>
        <span className="text-xs text-muted-foreground" data-testid="text-props-lock">
          {locked ? (
            "Props are locked"
          ) : (
            <>
              All props lock in <CountdownTimer deadline={lockTime} /> (
              {formatEastern(lockTime, { weekday: "short", hour: "numeric", minute: "2-digit" })})
            </>
          )}
        </span>
      </div>
      {props.map((prop) => {
        const pick = mine.get(prop.id);
        const game = prop.gameId != null ? gameById.get(prop.gameId) : undefined;
        const graded = prop.result !== "pending" && pick?.pointsEarned != null;
        const pushed = prop.result === "push";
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
              <Badge variant="outline" className="text-[10px]">
                {prop.points} pt{prop.points === 1 ? "" : "s"}
              </Badge>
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

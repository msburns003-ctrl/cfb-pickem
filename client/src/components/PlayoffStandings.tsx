import { useQuery } from "@tanstack/react-query";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { DollarSign, Trophy } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import type { PlayoffStandings as PlayoffStandingsData } from "@shared/playoff";

const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function leaderText(rows: PlayoffStandingsData["rows"]): string {
  const leaders = rows.filter((row) => row.potLeader);
  if (leaders.length === 0) return "Nobody has bought in yet.";
  const names = leaders.map((row) => row.name).join(", ");
  const points = leaders[0].playoffPoints;
  if (leaders.length === 1) return `${names} · ${points} pts`;
  return `Tied: ${names} · ${points} pts`;
}

export function PlayoffStandings() {
  const { user } = useAuth();
  const { data, isLoading, isError } = useQuery<PlayoffStandingsData>({ queryKey: ["/api/playoff/standings"] });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 6 }).map((_, i) => (
          <Skeleton key={i} className="h-14 w-full rounded-md" />
        ))}
      </div>
    );
  }

  if (isError || !data) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
        Couldn't load the playoff standings.
      </div>
    );
  }

  const leaders = data.rows.filter((row) => row.potLeader);

  return (
    <div className="flex flex-col gap-4">
      <h1 className="font-display text-xl font-semibold tracking-tight flex items-center gap-2">
        <Trophy className="h-5 w-5 text-accent" /> Playoff
      </h1>

      <div className="rounded-lg border border-card-border bg-card p-4" data-testid="card-playoff-pot">
        <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <DollarSign className="h-3.5 w-3.5 text-accent" aria-hidden />
          Side pot · winner take all
        </div>
        <p className="mt-1 font-display text-3xl font-semibold tracking-tight" data-testid="text-playoff-pot-total">
          {money(data.pot.total)}
        </p>
        <p className="mt-1 text-sm text-muted-foreground" data-testid="text-playoff-pot-math">
          {money(data.pot.seed)} from the commissioner + {data.pot.paidCount} {data.pot.paidCount === 1 ? "player" : "players"} × {money(data.pot.buyIn)}
          {(data.pot.extraTotal ?? 0) > 0 ? ` + ${money(data.pot.extraTotal)} extra` : ""}
        </p>
      </div>

      <div
        className={cn("rounded-lg border p-4", leaders.length > 0 ? "border-accent/50 bg-accent/10" : "border-card-border")}
        data-testid="card-playoff-leader"
      >
        <p className="text-xs uppercase tracking-wide text-muted-foreground">Current pot leader</p>
        <p className="mt-1 font-display text-lg font-semibold leading-snug" data-testid="text-playoff-leader">
          {leaderText(data.rows)}
        </p>
      </div>

      <p className="text-xs text-muted-foreground">
        Playoff points are graded game picks in playoff weeks: round 1 is 2, quarterfinals 3, semifinals 4, the national title 5. They also count in the season standings. The pot goes to the highest score among players who paid in.
      </p>

      {data.rows.length === 0 ? (
        <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
          Playoff standings will show once members are in the league.
        </div>
      ) : (
        <ol className="overflow-hidden rounded-lg border border-card-border">
          {data.rows.map((row) => {
            const mine = row.userId === user?.id;
            return (
              <li
                key={row.userId}
                className={cn(
                  "flex items-start gap-3 border-b border-card-border px-3 py-3 last:border-0",
                  row.potLeader && "bg-accent/10",
                  mine && !row.potLeader && "bg-primary/5",
                )}
                data-testid={`row-playoff-${row.userId}`}
              >
                <Badge variant="outline" className={cn("mt-0.5 min-w-8 shrink-0 justify-center", row.rank === 1 && "bg-accent text-accent-foreground")}>
                  {row.rank}
                </Badge>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium" title={row.name}>
                    {row.name}
                    {mine && <span className="ml-1.5 text-xs font-normal text-muted-foreground">(you)</span>}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-1.5">
                    {row.paid && (
                      <Badge variant="secondary" className="text-[10px]" data-testid={`badge-playoff-paid-${row.userId}`}>
                        In the pot
                      </Badge>
                    )}
                    {row.potLeader && (
                      <Badge className="bg-accent text-accent-foreground text-[10px] hover:bg-accent" data-testid={`badge-playoff-leader-${row.userId}`}>
                        Pot leader
                      </Badge>
                    )}
                    <span className="text-xs text-muted-foreground">{row.correctPicks} correct</span>
                  </div>
                </div>
                <div className="shrink-0 text-right">
                  <p className={cn("font-display text-lg font-semibold tabular-nums leading-none", row.playoffPoints < 0 && "text-destructive")}>
                    {row.playoffPoints}
                  </p>
                  <p className="mt-1 text-[10px] uppercase tracking-wide text-muted-foreground">pts</p>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}

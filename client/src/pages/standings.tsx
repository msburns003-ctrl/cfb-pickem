import { useQuery } from "@tanstack/react-query";
import { Link, useLocation } from "wouter";
import { Button } from "@/components/ui/button";
import { LeagueLeaders } from "@/components/LeagueLeaders";
import { PlayoffStandings } from "@/components/PlayoffStandings";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { BarChart3, Trophy, DollarSign, CheckCircle2, Circle, ArrowUp, ArrowDown, Minus } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import type { SeasonStatsResponse, Week } from "@shared/schema";

interface StandingsRow {
  userId: number;
  name: string;
  weeklyPoints: Record<number, number>;
  cristoBallPoints: number | null;
  cristoBallLivePoints?: number | null;
  totalPoints: number;
  rank: number;
  previousRank: number | null;
}

function RankChangeIndicator({ rank, previousRank }: { rank: number; previousRank: number | null }) {
  if (previousRank == null) {
    return <span className="text-xs text-muted-foreground/50" title="Not enough graded weeks yet">—</span>;
  }
  const delta = previousRank - rank; // positive = moved up (lower rank number is better)
  if (delta === 0) {
    return (
      <span className="inline-flex items-center text-muted-foreground" title="No change since last week">
        <Minus className="h-3.5 w-3.5" />
      </span>
    );
  }
  if (delta > 0) {
    return (
      <span
        className="inline-flex items-center gap-0.5 text-green-600 dark:text-green-400"
        title={`Up ${delta} spot${delta === 1 ? "" : "s"} since last week`}
      >
        <ArrowUp className="h-3.5 w-3.5" />
        <span className="text-xs font-medium">{delta}</span>
      </span>
    );
  }
  return (
    <span
      className="inline-flex items-center gap-0.5 text-destructive"
      title={`Down ${Math.abs(delta)} spot${Math.abs(delta) === 1 ? "" : "s"} since last week`}
    >
      <ArrowDown className="h-3.5 w-3.5" />
      <span className="text-xs font-medium">{Math.abs(delta)}</span>
    </span>
  );
}

interface StandingsResponse {
  rows: StandingsRow[];
  weeks: Week[];
  // The in-progress week: locked, past the pick deadline, or still open with
  // graded points from early games. Its points so far are already in totals.
  currentWeek: Week | null;
  // How many Cristo-Ball questions have actual results entered so far.
  // Present once the admin starts entering actuals.
  cristoBall?: { decided: number; total: number } | null;
}

function rankBadgeClass(rank: number) {
  if (rank === 1) return "bg-accent text-accent-foreground";
  if (rank === 2) return "bg-secondary text-secondary-foreground";
  if (rank === 3) return "bg-secondary text-secondary-foreground";
  return "bg-transparent";
}

// Rank, Δ and Member stay pinned on the left and Total on the right while the
// week columns scroll between them. Pinned cells need a solid background;
// your own row gets the same tint as the rest of it, mixed solid.
const STICKY_RANK = "sticky left-0 z-10 w-14 min-w-14";
const STICKY_DELTA = "sticky left-14 z-10 w-10 min-w-10";
// Dividers are drawn as 1px shadows: borders don't render reliably on sticky table cells.
const STICKY_MEMBER = "sticky left-24 z-10 shadow-[1px_0_0_0_hsl(var(--card-border))]";
const STICKY_TOTAL = "sticky right-0 z-10 shadow-[-1px_0_0_0_hsl(var(--card-border))]";
const YOU_SOLID_BG = "bg-[color-mix(in_srgb,hsl(var(--primary))_5%,hsl(var(--background)))]";

function SeasonStandings() {
  const { user } = useAuth();
  const { data, isLoading } = useQuery<StandingsResponse>({ queryKey: ["/api/standings"] });
  const { data: stats } = useQuery<SeasonStatsResponse>({ queryKey: ["/api/stats"] });

  if (isLoading || !data) {
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full rounded-md" />
        ))}
      </div>
    );
  }

  if (data.rows.length === 0) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
        Standings will appear once the first week is graded.
      </div>
    );
  }

  // Cristo-Ball live mode: the admin has started entering actual results but
  // hasn't run the final grade yet. The Cristo-Ball column then shows each
  // member's earned-so-far points, which also count in the Total column.
  const cristoBallLive =
    !!data.cristoBall && data.cristoBall.decided > 0 && data.rows.every((r) => r.cristoBallPoints == null);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-xl font-semibold tracking-tight flex items-center gap-2">
          <Trophy className="h-5 w-5 text-accent" /> Season Standings
        </h1>
        <Button asChild variant="outline" size="sm">
          <Link href="/stats" data-testid="link-my-stats">
            <BarChart3 className="h-4 w-4" /> My stats
          </Link>
        </Button>
      </div>
      {stats && stats.weeks.length > 0 && <LeagueLeaders data={stats} />}
      <div className="overflow-x-auto rounded-lg border border-card-border">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-card-border bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
              <th className={cn(STICKY_RANK, "bg-muted px-3 py-2 font-medium")}>Rank</th>
              <th className={cn(STICKY_DELTA, "bg-muted px-3 py-2 font-medium")} title="Change since last graded week">
                Δ
              </th>
              <th className={cn(STICKY_MEMBER, "bg-muted px-3 py-2 font-medium")}>Member</th>
              {data.weeks.map((w) => (
                <th key={w.id} className="px-3 py-2 text-center font-medium whitespace-nowrap">
                  {w.label}
                </th>
              ))}
              {data.currentWeek && (
                <th
                  className="bg-accent/10 px-3 py-2 text-center font-medium whitespace-nowrap"
                  title="Points so far this week; updates as games are graded"
                  data-testid="th-current-week"
                >
                  {data.currentWeek.label}
                  <div className="text-[10px] font-normal normal-case text-accent">in progress</div>
                </th>
              )}
              <th
                className="px-3 py-2 text-center font-medium whitespace-nowrap"
                title={
                  cristoBallLive
                    ? "Cristo-Ball points earned from actual results entered so far, included in Total. Undecided questions count 0 until results are entered."
                    : "Season-long Cristo-Ball points, added to Total once the final grade is run"
                }
              >
                Cristo-Ball
                {cristoBallLive && (
                  <div className="text-[10px] font-normal normal-case text-accent">
                    {data.cristoBall!.decided} of {data.cristoBall!.total} decided
                  </div>
                )}
              </th>
              <th className={cn(STICKY_TOTAL, "bg-muted px-3 py-2 text-right font-medium")}>Total</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row) => {
              const stickyBg = row.userId === user?.id ? YOU_SOLID_BG : "bg-background";
              return (
              <tr
                key={row.userId}
                className={cn(
                  "border-b border-card-border last:border-0",
                  row.userId === user?.id && "bg-primary/5",
                )}
                data-testid={`row-standings-${row.userId}`}
              >
                <td className={cn(STICKY_RANK, stickyBg, "px-3 py-2")}>
                  <Badge variant="outline" className={cn("min-w-8 justify-center", rankBadgeClass(row.rank))}>
                    {row.rank}
                  </Badge>
                </td>
                <td className={cn(STICKY_DELTA, stickyBg, "px-3 py-2")}>
                  <RankChangeIndicator rank={row.rank} previousRank={row.previousRank} />
                </td>
                <td className={cn(STICKY_MEMBER, stickyBg, "max-w-40 truncate px-3 py-2 font-medium whitespace-nowrap")}>
                  <Link href={`/stats/${row.userId}`} className="hover:underline" data-testid={`link-stats-${row.userId}`}>
                    {row.name}
                  </Link>
                  {row.userId === user?.id && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
                </td>
                {data.weeks.map((w) => (
                  <td key={w.id} className="px-3 py-2 text-center text-muted-foreground">
                    {row.weeklyPoints[w.id] ?? "–"}
                  </td>
                ))}
                {data.currentWeek && (
                  <td className="bg-accent/10 px-3 py-2 text-center font-medium" data-testid={`text-current-week-${row.userId}`}>
                    {row.weeklyPoints[data.currentWeek.id] ?? 0}
                  </td>
                )}
                <td
                  className="px-3 py-2 text-center text-muted-foreground"
                  title={
                    cristoBallLive && row.cristoBallPoints == null && row.cristoBallLivePoints != null
                      ? "Earned so far from actuals entered — included in Total"
                      : undefined
                  }
                >
                  {row.cristoBallPoints ??
                    (cristoBallLive && row.cristoBallLivePoints != null ? row.cristoBallLivePoints : "–")}
                </td>
                <td className={cn(STICKY_TOTAL, stickyBg, "px-3 py-2 text-right font-display font-semibold")}>
                  {row.totalPoints}
                </td>
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {(data.weeks.length > 0 || data.currentWeek) && (
      <div className="flex flex-col gap-2">
        <h2 className="font-display text-lg font-semibold tracking-tight flex items-center gap-2">
          <DollarSign className="h-4 w-4 text-accent" /> Weekly Winners
        </h2>
        <div className="overflow-x-auto rounded-lg border border-card-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-card-border bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2 font-medium">Week</th>
                <th className="px-3 py-2 font-medium">Winner</th>
                <th className="px-3 py-2 text-center font-medium">Points</th>
                <th className="px-3 py-2 text-right font-medium">Payout</th>
              </tr>
            </thead>
            <tbody>
              {data.weeks.map((w) => {
                const maxPoints = Math.max(...data.rows.map((r) => r.weeklyPoints[w.id] ?? 0));
                const winners = data.rows.filter((r) => (r.weeklyPoints[w.id] ?? 0) === maxPoints);
                return (
                  <tr key={w.id} className="border-b border-card-border last:border-0" data-testid={`row-weekly-winner-${w.id}`}>
                    <td className="px-3 py-2 whitespace-nowrap">{w.label}</td>
                    <td className="px-3 py-2 font-medium">{winners.map((r) => r.name).join(", ")}</td>
                    <td className="px-3 py-2 text-center text-muted-foreground">{maxPoints}</td>
                    <td className="px-3 py-2 text-right">
                      {w.payoutAmount != null ? (
                        <span className="inline-flex items-center gap-1 justify-end">
                          ${w.payoutAmount.toFixed(2)}
                          {w.payoutPaid ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-green-600 dark:text-green-400" aria-label="Paid" />
                          ) : (
                            <Circle className="h-3.5 w-3.5 text-muted-foreground" aria-label="Unpaid" />
                          )}
                        </span>
                      ) : (
                        <span className="text-muted-foreground">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
              {data.currentWeek &&
                (() => {
                  const cw = data.currentWeek;
                  const maxPoints = Math.max(0, ...data.rows.map((r) => r.weeklyPoints[cw.id] ?? 0));
                  const leaders = data.rows.filter((r) => (r.weeklyPoints[cw.id] ?? 0) === maxPoints);
                  return (
                    <tr className="bg-accent/10" data-testid="row-weekly-winner-current">
                      <td className="px-3 py-2 whitespace-nowrap">
                        {cw.label}
                        <span className="ml-1.5 text-xs text-accent">in progress</span>
                      </td>
                      <td className="px-3 py-2">
                        {maxPoints > 0 ? (
                          <>
                            <span className="text-xs text-muted-foreground">Leading: </span>
                            <span className="font-medium">{leaders.map((r) => r.name).join(", ")}</span>
                          </>
                        ) : (
                          <span className="text-muted-foreground">No games graded yet</span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center text-muted-foreground">{maxPoints > 0 ? maxPoints : "—"}</td>
                      <td className="px-3 py-2 text-right text-muted-foreground">—</td>
                    </tr>
                  );
                })()}
            </tbody>
          </table>
        </div>
      </div>
      )}
    </div>
  );
}

export default function StandingsPage() {
  const [location, setLocation] = useLocation();
  const tab = location === "/standings/playoff" ? "playoff" : "season";

  return (
    <Tabs value={tab} onValueChange={(value) => setLocation(value === "playoff" ? "/standings/playoff" : "/standings")}>
      <TabsList className="grid w-full grid-cols-2" data-testid="standings-tabs">
        <TabsTrigger value="season" data-testid="tab-standings-season">
          Season
        </TabsTrigger>
        <TabsTrigger value="playoff" data-testid="tab-standings-playoff">
          Playoff
        </TabsTrigger>
      </TabsList>
      <TabsContent value="season" className="mt-4">
        <SeasonStandings />
      </TabsContent>
      <TabsContent value="playoff" className="mt-4">
        <PlayoffStandings />
      </TabsContent>
    </Tabs>
  );
}

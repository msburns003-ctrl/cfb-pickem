import { useLayoutEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { GridByGame } from "@/components/GridByGame";
import { TeamLogo } from "@/components/TeamLogo";
import { useTeamInfo } from "@/hooks/use-team-info";
import { scoreFor, tallyWeek, type WeekTally } from "@/lib/projection";
import { LayoutGrid, Lock, TrendingUp } from "lucide-react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/lib/auth";
import { formatEastern } from "@/lib/time";
import { useNow } from "@/hooks/use-now";
import { useLiveScores } from "@/hooks/use-live-scores";
import { livePickStatus } from "@shared/outcome";
import type { GridResponse } from "@/lib/grid-pdf";
import type { Week } from "@shared/schema";

function useWeeksList() {
  return useQuery<{ weeks: Week[] }>({ queryKey: ["/api/weeks"] });
}

function shortTeam(name: string) {
  // Trim to last word or two for compact grid cells (e.g. "Ohio State" -> "Ohio St")
  return name.length > 12 ? name.slice(0, 11) + "…" : name;
}

function shortTeamLabel(name: string, rank: number | null) {
  const label = shortTeam(name);
  return rank ? `#${rank} ${label}` : label;
}

export default function GridPage() {
  const { user } = useAuth();
  const { data: weeksData } = useWeeksList();
  const [selectedWeekId, setSelectedWeekId] = useState<number | null>(null);
  const nameColRef = useRef<HTMLTableCellElement>(null);
  const [nameColWidth, setNameColWidth] = useState(0);
  // Phones default to the by-game view; the full table stays one tap away.
  const [mobileView, setMobileView] = useState<"games" | "table">("games");

  const weeks = weeksData?.weeks ?? [];
  const activeWeekId = selectedWeekId ?? weeks.find((w) => w.status !== "setup")?.id ?? weeks[0]?.id ?? null;
  const activeWeek = weeks.find((w) => w.id === activeWeekId) ?? null;

  const { data, isLoading, error } = useQuery<GridResponse>({
    queryKey: [`/api/weeks/${activeWeekId}/grid`],
    enabled: !!activeWeekId,
  });

  const now = useNow();
  const liveScores = useLiveScores(activeWeekId, [...(data?.games ?? []), ...(data?.upsetGames ?? [])], now);
  const teamInfo = useTeamInfo(activeWeekId);
  // Column header team: logo + abbreviation when available, else the shortened name.
  const headerTeam = (team: string, rank: number | null) => {
    const info = teamInfo[team];
    if (!info?.logo || !info.abbreviation) return shortTeamLabel(team, rank);
    return (
      <span className="inline-flex items-center gap-1 align-middle">
        <TeamLogo info={info} size={16} />
        {rank ? `#${rank} ${info.abbreviation}` : info.abbreviation}
      </span>
    );
  };
  // A picked team as logo + abbreviation when ESPN has them (more compact
  // than a cut-off name), else the shortened name. Full name on hover.
  const teamCell = (team: string) => {
    const info = teamInfo[team];
    if (!info?.logo || !info.abbreviation) return shortTeam(team);
    return (
      <span className="inline-flex items-center gap-1 align-middle" title={team}>
        <TeamLogo info={info} size={16} />
        {info.abbreviation}
      </span>
    );
  };
  const lockWeek = data?.week.lockOfWeekEnabled === true;
  const upsetWeek = data?.week.upsetPickEnabled !== false;
  const tallies = new Map<number, WeekTally>(
    (data?.grid ?? []).map((row) => [
      row.userId,
      tallyWeek(
        data!.games,
        row.picks,
        row.weekPoints,
        row.upsetPick && {
          ...row.upsetPick,
          game: data!.upsetGames?.find((g) => g.id === row.upsetPick!.gameId),
        },
        liveScores,
        lockWeek,
      ),
    ]),
  );
  // Projected points only mean something while some pick is still riding on a score.
  const showProjection = Array.from(tallies.values()).some(
    (t) => t.liveWinning + t.liveLosing + t.liveEven > 0 || t.upsetLive !== null,
  );
  const showUnofficialNote = !!data?.grid.some((row) =>
    data.games.some((g) => row.picks[g.id]?.isCorrect == null && row.picks[g.id] && scoreFor(g, liveScores)),
  );

  // Measure the actual rendered width of the Member column (it hugs its
  // content) so the pinned Pts column can sit flush against it with no gap.
  useLayoutEffect(() => {
    const measure = () => {
      if (nameColRef.current) setNameColWidth(nameColRef.current.getBoundingClientRect().width);
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [data, mobileView]);

  if (!weeks.length) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
        No weeks have been set up yet.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-display text-xl font-semibold tracking-tight flex items-center gap-2">
          <LayoutGrid className="h-5 w-5 text-accent" /> Picks Grid
        </h1>
        <Select value={activeWeekId ? String(activeWeekId) : undefined} onValueChange={(v) => setSelectedWeekId(Number(v))}>
          <SelectTrigger className="w-44" data-testid="select-grid-week">
            <SelectValue placeholder="Select week" />
          </SelectTrigger>
          <SelectContent>
            {weeks.map((w) => (
              <SelectItem key={w.id} value={String(w.id)}>
                {w.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {isLoading && (
        <div className="flex flex-col gap-2">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-10 w-full rounded-md" />
          ))}
        </div>
      )}

      {!isLoading && error && (
        <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground" data-testid="text-grid-locked">
          <Lock className="h-5 w-5" />
          <p>{error instanceof Error ? error.message : "The picks grid unlocks once this week's picks are locked."}</p>
        </div>
      )}

      {!isLoading && !error && data && data.games.length > 0 && (
        <ToggleGroup
          type="single"
          variant="outline"
          size="sm"
          value={mobileView}
          onValueChange={(v) => v && setMobileView(v as "games" | "table")}
          className="justify-start sm:hidden"
          data-testid="toggle-grid-view"
        >
          <ToggleGroupItem value="games" data-testid="toggle-grid-view-games">By game</ToggleGroupItem>
          <ToggleGroupItem value="table" data-testid="toggle-grid-view-table">Table</ToggleGroupItem>
        </ToggleGroup>
      )}

      {!isLoading && !error && data && (
        <>
          {data.games.length > 0 && (
            <div className={cn(mobileView === "games" ? "block" : "hidden", "sm:hidden")}>
              <GridByGame
                data={data}
                liveScores={liveScores}
                currentUserId={user?.id}
                projected={showProjection ? tallies : null}
                teamInfo={teamInfo}
              />
            </div>
          )}
          {data.games.length === 0 ? (
            <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
              No games were selected for this week.
            </div>
          ) : (
            <div className={cn("overflow-x-auto rounded-lg border border-card-border sm:block", mobileView === "table" ? "block" : "hidden")}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-card-border bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                    <th ref={nameColRef} className="sticky left-0 z-20 max-w-40 truncate bg-muted px-3 py-2 font-medium">Member</th>
                    <th
                      className="sticky z-20 border-r border-card-border bg-muted px-3 py-2 text-center font-medium whitespace-nowrap"
                      style={{ left: nameColWidth }}
                    >
                      Pts
                    </th>
                    {showProjection && (
                      <th
                        className="border-r border-card-border px-3 py-2 text-center font-medium whitespace-nowrap"
                        title="Points if current scores hold (unofficial)"
                      >
                        Proj
                      </th>
                    )}
                    {data.games.map((g) => (
                      <th key={g.id} className="px-3 py-2 text-center font-medium whitespace-nowrap">
                        <div>
                          <span title={`${g.awayTeam} @ ${g.homeTeam}`}>
                            {headerTeam(g.awayTeam, g.awayRank)} @ {headerTeam(g.homeTeam, g.homeRank)}
                          </span>
                          {g.isWagerGame ? (
                            <Badge variant="outline" className="ml-1">Wager 1–5</Badge>
                          ) : g.pointValue != null ? (
                            <Badge variant="outline" className="ml-1">{g.pointValue} pt{g.pointValue === 1 ? "" : "s"}</Badge>
                          ) : (
                            g.isMoneyGame && <Badge variant="outline" className="ml-1 text-accent">$</Badge>
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] font-normal text-muted-foreground/80">
                          {g.favoriteTeam === g.awayTeam ? "-" : "+"}
                          {g.spread} · {formatEastern(g.kickoff, { weekday: "short", hour: "numeric", minute: "2-digit" })}
                        </div>
                        {(() => {
                          const score = scoreFor(g, liveScores);
                          if (!score) return null;
                          return (
                            <div
                              className={cn(
                                "mt-0.5 text-[11px] font-semibold normal-case",
                                score.state === "in" ? "text-destructive" : "text-foreground",
                              )}
                              data-testid={`text-grid-score-${g.id}`}
                            >
                              {score.state === "in" ? "Live" : "Final"} {score.awayScore}–{score.homeScore}
                              {score.state === "in" && <span className="font-normal text-muted-foreground"> · {score.detail}</span>}
                            </div>
                          );
                        })()}
                      </th>
                    ))}
                    {(data.props ?? []).map((pr) => (
                      <th key={`prop-${pr.id}`} className="px-3 py-2 text-center font-medium whitespace-nowrap" data-testid={`th-prop-${pr.id}`}>
                        <div>{pr.playerName}</div>
                        <div className="mt-0.5 text-[10px] font-normal text-muted-foreground/80">
                          {pr.statLabel} · {pr.line}
                          {pr.result !== "pending" && ` · actual ${pr.actualValue}`}
                        </div>
                      </th>
                    ))}
                    {upsetWeek && (
                      <th className="px-3 py-2 text-center font-medium whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <TrendingUp className="h-3.5 w-3.5" /> Upset
                        </span>
                      </th>
                    )}
                  </tr>
                </thead>
                <tfoot>
                  <tr className="border-b-0 border-t border-card-border bg-muted/30 text-xs" data-testid="row-consensus">
                    <td className="sticky left-0 z-20 max-w-40 truncate bg-muted px-3 py-2 font-medium text-muted-foreground">
                      Consensus
                    </td>
                    <td className="sticky z-20 border-r border-card-border bg-muted px-3 py-2" style={{ left: nameColWidth }} />
                    {showProjection && <td className="border-r border-card-border px-3 py-2" />}
                    {data.games.map((g) => {
                      const c = data.consensus[g.id];
                      if (!c || c.totalPicks === 0) {
                        return (
                          <td key={g.id} className="px-3 py-2 text-center text-muted-foreground/50">
                            —
                          </td>
                        );
                      }
                      const awayMajority = c.awayPct >= c.homePct;
                      return (
                        <td key={g.id} className="px-3 py-2 text-center whitespace-nowrap">
                          <div
                            className="flex items-center justify-center gap-1"
                            title={`${g.awayTeam}: ${c.awayCount} pick${c.awayCount === 1 ? "" : "s"} \u00b7 ${g.homeTeam}: ${c.homeCount} pick${c.homeCount === 1 ? "" : "s"}`}
                          >
                            <span className={cn(awayMajority ? "font-semibold text-foreground" : "text-muted-foreground")}>
                              {c.awayPct}%
                            </span>
                            <span className="text-muted-foreground/40">/</span>
                            <span className={cn(!awayMajority ? "font-semibold text-foreground" : "text-muted-foreground")}>
                              {c.homePct}%
                            </span>
                          </div>
                          <div className="mt-1 flex h-1 w-full overflow-hidden rounded-full bg-muted">
                            <div className="h-full bg-accent/70" style={{ width: `${c.awayPct}%` }} />
                            <div className="h-full bg-secondary" style={{ width: `${c.homePct}%` }} />
                          </div>
                        </td>
                      );
                    })}
                    {(data.props ?? []).map((pr) => (
                      <td key={`prop-${pr.id}`} className="px-3 py-2" />
                    ))}
                    {upsetWeek && <td className="px-3 py-2" />}
                  </tr>
                </tfoot>
                <tbody>
                  {data.grid.map((row) => (
                    <tr
                      key={row.userId}
                      className={cn(
                        "border-b border-card-border last:border-0",
                        row.userId === user?.id && "bg-primary/5",
                      )}
                      data-testid={`row-grid-${row.userId}`}
                    >
                      <td className="sticky left-0 z-20 max-w-40 truncate bg-background px-3 py-2 font-medium" title={row.name}>
                        {row.name}
                        {row.userId === user?.id && <span className="ml-1.5 text-xs text-muted-foreground">(you)</span>}
                      </td>
                      <td
                        className="sticky z-20 border-r border-card-border bg-background px-3 py-2 text-center font-semibold whitespace-nowrap"
                        style={{ left: nameColWidth }}
                        data-testid={`text-grid-points-${row.userId}`}
                      >
                        {row.weekPoints}
                      </td>
                      {showProjection && (
                        <td
                          className="border-r border-card-border px-3 py-2 text-center italic whitespace-nowrap text-muted-foreground"
                          data-testid={`text-grid-projected-${row.userId}`}
                        >
                          {tallies.get(row.userId)?.projectedPoints ?? row.weekPoints}
                        </td>
                      )}
                      {data.games.map((g) => {
                        const pick = row.picks[g.id];
                        const score = scoreFor(g, liveScores);
                        const status =
                          pick && pick.isCorrect == null && score
                            ? livePickStatus(g, pick.selectedTeam, score.awayScore, score.homeScore)
                            : null;
                        return (
                          <td
                            key={g.id}
                            className={cn(
                              "px-3 py-2 text-center whitespace-nowrap",
                              pick?.isCorrect === true && "text-green-600 dark:text-green-400 font-medium",
                              pick?.isCorrect === false && "text-destructive/80",
                              status && "italic",
                              status === "winning" && "text-green-600/80 dark:text-green-400/80",
                              status === "losing" && "text-destructive/60",
                            )}
                          >
                            {pick ? teamCell(pick.selectedTeam) : <span className="text-muted-foreground">—</span>}
                            {g.isWagerGame && pick?.wager != null && (
                              <span className="ml-1 text-xs font-semibold" title={`Wager: ${pick.wager} point${pick.wager === 1 ? "" : "s"}`} data-testid={`text-wager-${row.userId}-${g.id}`}>
                                ×{pick.wager}
                              </span>
                            )}
                            {lockWeek && pick?.isLock && (
                              <Lock className="ml-1 inline h-3 w-3 align-middle text-amber-600 dark:text-amber-400" aria-label="Lock of the Week" />
                            )}
                          </td>
                        );
                      })}
                      {(data.props ?? []).map((pr) => {
                        const pp = row.propPicks?.[pr.id];
                        return (
                          <td
                            key={`prop-${pr.id}`}
                            className={cn(
                              "px-3 py-2 text-center whitespace-nowrap capitalize",
                              !pp && "text-muted-foreground",
                              pr.result === "push" && pp && "text-muted-foreground",
                              pr.result !== "push" && pp?.isCorrect === true && "font-medium text-green-600 dark:text-green-400",
                              pr.result !== "push" && pp?.isCorrect === false && "text-destructive/80",
                            )}
                            data-testid={`text-grid-prop-${pr.id}-${row.userId}`}
                          >
                            {pp ? pp.selection : "—"}
                          </td>
                        );
                      })}
                      {upsetWeek && <td
                        className={cn(
                          "px-3 py-2 text-center whitespace-nowrap",
                          (!row.upsetPick || row.upsetPick.result === "pending") && "text-muted-foreground",
                          row.upsetPick?.result === "win" && "text-green-600 dark:text-green-400 font-medium",
                          row.upsetPick?.result === "loss" && "text-destructive/80",
                          row.upsetPick?.result === "push" && "text-amber-600 dark:text-amber-400",
                          tallies.get(row.userId)?.upsetLive && "italic",
                          tallies.get(row.userId)?.upsetLive === "winning" && "text-green-600/80 dark:text-green-400/80",
                          tallies.get(row.userId)?.upsetLive === "losing" && "text-destructive/60",
                        )}
                        data-testid={`text-grid-upset-${row.userId}`}
                      >
                        {row.upsetPick ? (
                          <>
                            {teamCell(row.upsetPick.underdogTeam)}
                            {row.upsetPick.result !== "pending" && (
                              <span className="ml-1 text-xs opacity-80">
                                {row.upsetPick.result === "win"
                                  ? `+${row.upsetPick.pointsEarned}`
                                  : row.upsetPick.result === "push"
                                    ? "push"
                                    : "+0"}
                              </span>
                            )}
                          </>
                        ) : (
                          "—"
                        )}
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {showUnofficialNote && (
            <p className={cn("text-xs text-muted-foreground sm:block", mobileView === "table" ? "block" : "hidden")} data-testid="text-grid-unofficial-note">
              <span className="italic">Italic</span> picks{showProjection && " and projected (Proj) points"} are unofficial,
              based on the current score. Points count once the week is graded.
            </p>
          )}
        </>
      )}
    </div>
  );
}

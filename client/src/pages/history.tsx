import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Landmark, Trophy, Medal } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { AllTimeRow, ArchiveSeason, ChampionRow, WeeklyRecords } from "@shared/history";

type HistoryResponse =
  | { available: false }
  | { available: true; note: string; champions: ChampionRow[]; allTime: AllTimeRow[]; archive: ArchiveSeason[]; weeklyRecords: WeeklyRecords };

const fmt = (n: number | null | undefined, digits = 0) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits }));
const seasonsText = (years: number[]) => (years.length ? years.join(", ") : "none");

function Caption({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid={testId}>
      {children}
    </p>
  );
}

function HallOfFame({ champions }: { champions: ChampionRow[] }) {
  const rows = [...champions].sort((a, b) => b.year - a.year);
  return (
    <div className="flex flex-col gap-2" data-testid="history-hall-of-fame">
      {rows.map((c) => {
        if ("noSeason" in c && c.noSeason) {
          return (
            <div key={c.year} className="flex items-center gap-3 rounded-lg border border-dashed border-border px-4 py-3 text-muted-foreground" data-testid={`champion-${c.year}`}>
              <span className="w-12 font-display font-semibold tabular-nums">{c.year}</span>
              <span className="text-sm">{c.label}</span>
            </div>
          );
        }
        if ("inProgress" in c && c.inProgress) {
          return (
            <div key={c.year} className="flex items-center gap-3 rounded-lg border border-card-border bg-card px-4 py-3" data-testid={`champion-${c.year}`}>
              <span className="w-12 font-display font-semibold tabular-nums">{c.year}</span>
              <Badge variant="secondary">{c.label}</Badge>
              {c.leader && (
                <span className="text-sm text-muted-foreground">
                  Leader: {c.leader} ({fmt(c.leaderPoints)} pts)
                </span>
              )}
            </div>
          );
        }
        const ch = c as Extract<ChampionRow, { champion: string | null }>;
        return (
          <div key={c.year} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-card-border bg-card px-4 py-3" data-testid={`champion-${c.year}`}>
            <span className="w-12 font-display font-semibold tabular-nums">{c.year}</span>
            <Trophy className="h-4 w-4 shrink-0 text-accent" aria-hidden />
            <span className="font-medium" data-testid={`champion-name-${c.year}`}>{ch.champion ?? "—"}</span>
            <span className="text-sm tabular-nums text-muted-foreground">{fmt(ch.totalPoints)} pts</span>
            {ch.runnerUp && <span className="w-full pl-[3.75rem] text-xs text-muted-foreground sm:ml-auto sm:w-auto sm:pl-0">Runner-up: {ch.runnerUp}</span>}
          </div>
        );
      })}
    </div>
  );
}

type SortKey = "careerPoints" | "avgPoints" | "titles" | "seasonsPlayed" | "avgFinish";

function AllTime({ rows, note }: { rows: AllTimeRow[]; note: string }) {
  const [sort, setSort] = useState<SortKey>("careerPoints");
  const sorted = useMemo(() => {
    const dir = sort === "avgFinish" ? 1 : -1; // lower average finish is better
    return [...rows].sort((a, b) => dir * ((a[sort] ?? 99) - (b[sort] ?? 99)) || b.careerPoints - a.careerPoints || a.player.localeCompare(b.player));
  }, [rows, sort]);
  const head = (key: SortKey, label: string) => (
    <TableHead className="text-right">
      <button type="button" onClick={() => setSort(key)} className={cn("font-medium hover:text-foreground", sort === key && "text-foreground underline underline-offset-4")} data-testid={`sort-${key}`}>
        {label}
      </button>
    </TableHead>
  );
  return (
    <div className="flex flex-col gap-3" data-testid="history-all-time">
      <Caption testId="history-note">{note}</Caption>
      <div className="overflow-x-auto rounded-lg border border-card-border bg-card">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Player</TableHead>
              {head("titles", "Titles")}
              {head("seasonsPlayed", "Seasons")}
              {head("careerPoints", "Career pts")}
              {head("avgPoints", "Avg pts")}
              <TableHead className="text-right">Best</TableHead>
              {head("avgFinish", "Avg finish")}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sorted.map((r) => (
              <TableRow key={r.playerId} data-testid={`row-alltime-${r.playerId}`}>
                <TableCell className="whitespace-nowrap font-medium">
                  {r.player}
                  {r.titleYears.length > 0 && <div className="text-xs font-normal text-muted-foreground">{r.titleYears.join(", ")}</div>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{r.titles || "—"}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {r.seasonsPlayed}
                  {r.partialSeasons > 0 && <span title="Includes partial seasons (withdrawn)"> *</span>}
                </TableCell>
                <TableCell className="text-right tabular-nums">{fmt(r.careerPoints)}</TableCell>
                <TableCell className="text-right tabular-nums">{fmt(r.avgPoints, 1)}</TableCell>
                <TableCell className="text-right tabular-nums">{r.bestFinish ?? "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{fmt(r.avgFinish, 1)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <Caption>* includes a partial season (player withdrew). Tap a column heading to sort.</Caption>
    </div>
  );
}

function Archive({ archive }: { archive: ArchiveSeason[] }) {
  const [year, setYear] = useState<string>(String(archive[0]?.year ?? ""));
  const season = archive.find((s) => String(s.year) === year);
  const showSplit = !!season?.standings.some((r) => r.playoff != null);
  const showPayout = !!season?.standings.some((r) => r.payout != null);
  return (
    <div className="flex flex-col gap-3" data-testid="history-archive">
      <Select value={year} onValueChange={setYear}>
        <SelectTrigger className="w-40" data-testid="select-archive-season">
          <SelectValue placeholder="Season" />
        </SelectTrigger>
        <SelectContent>
          {archive.map((s) => (
            <SelectItem key={s.year} value={String(s.year)}>
              {s.year}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {season?.noSeason ? (
        <div className="rounded-lg border border-dashed border-border p-6 text-center text-muted-foreground" data-testid="archive-no-season">
          {season.label}
        </div>
      ) : season ? (
        <div className="overflow-x-auto rounded-lg border border-card-border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                <TableHead>Player</TableHead>
                {showSplit && <TableHead className="text-right">Regular</TableHead>}
                {showSplit && <TableHead className="text-right">Playoff</TableHead>}
                <TableHead className="text-right">Total</TableHead>
                {showPayout && <TableHead className="text-right">Payout</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {season.standings.map((r, i) => (
                <TableRow key={`${r.player}-${i}`} data-testid={`row-archive-${season.year}-${i}`}>
                  <TableCell className="tabular-nums">{r.rank}</TableCell>
                  <TableCell className="whitespace-nowrap font-medium">
                    {r.player}
                    {r.withdrawn && <Badge variant="outline" className="ml-2">withdrew</Badge>}
                  </TableCell>
                  {showSplit && <TableCell className="text-right tabular-nums">{fmt(r.regular)}</TableCell>}
                  {showSplit && <TableCell className="text-right tabular-nums">{fmt(r.playoff)}</TableCell>}
                  <TableCell className="text-right font-medium tabular-nums">{fmt(r.total)}</TableCell>
                  {showPayout && <TableCell className="text-right tabular-nums">{r.payout != null ? `$${fmt(r.payout, r.payout % 1 ? 2 : 0)}` : "—"}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      ) : null}
    </div>
  );
}

function RecordCard({ title, caption, testId, children }: { title: string; caption: string; testId: string; children: React.ReactNode }) {
  return (
    <Card data-testid={testId}>
      <CardHeader className="pb-2">
        <CardTitle className="text-base">{title}</CardTitle>
        <Caption>{caption}</Caption>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function WeeklyRecordsView({ rec }: { rec: WeeklyRecords }) {
  if (rec.seasonsCovered.length === 0) {
    return <div className="rounded-lg border border-dashed border-border p-6 text-center text-muted-foreground">No weekly data yet.</div>;
  }
  const covered = `Seasons covered: ${seasonsText(rec.seasonsCovered)}.`;
  const li = "flex items-baseline justify-between gap-3 border-b border-border/60 py-1.5 text-sm last:border-0";
  return (
    <div className="flex flex-col gap-4" data-testid="history-weekly">
      <Caption testId="weekly-note">{rec.note}</Caption>
      <RecordCard title="Best single weeks" caption={covered} testId="card-best-weeks">
        {rec.bestWeeks.map((w, i) => (
          <div key={i} className={li}>
            <span>
              <span className="font-medium">{w.player}</span> <span className="text-muted-foreground">{w.season} wk {w.week}</span>
            </span>
            <span className="font-medium tabular-nums">{w.points} pts</span>
          </div>
        ))}
      </RecordCard>
      <RecordCard
        title="Weekly wins"
        caption={`Outright wins only (strictly highest score; ties for the top are not counted — ${rec.tiedTopWeeks} tied week${rec.tiedTopWeeks === 1 ? "" : "s"}). ${covered}`}
        testId="card-weekly-wins"
      >
        {rec.weeklyWins.slice(0, 10).map((w) => (
          <div key={w.player} className={li}>
            <span className="font-medium">{w.player}</span>
            <span className="tabular-nums">{w.wins}</span>
          </div>
        ))}
      </RecordCard>
      <RecordCard
        title="Longest weekly-win streaks"
        caption={`Consecutive weeks with an outright win, within one season (runs of 2+). ${covered}`}
        testId="card-streaks"
      >
        {rec.streaks.length === 0 ? (
          <p className="text-sm text-muted-foreground">No streaks of two or more.</p>
        ) : (
          rec.streaks.map((s, i) => (
            <div key={i} className={li}>
              <span>
                <span className="font-medium">{s.player}</span> <span className="text-muted-foreground">{s.season} wks {s.startWeek}–{s.endWeek}</span>
              </span>
              <span className="tabular-nums">{s.length} weeks</span>
            </div>
          ))
        )}
      </RecordCard>
      <RecordCard title={`Most ${rec.bigWeekThreshold}+ point weeks`} caption={`Weeks scoring ${rec.bigWeekThreshold} or more points. ${covered}`} testId="card-big-weeks">
        {rec.bigWeeks.map((b) => (
          <div key={b.player} className={li}>
            <span className="font-medium">{b.player}</span>
            <span className="tabular-nums">
              {b.count} <span className="text-xs text-muted-foreground">of {b.weeksPlayed}</span>
            </span>
          </div>
        ))}
      </RecordCard>
    </div>
  );
}

export default function HistoryPage() {
  const { data, isLoading } = useQuery<HistoryResponse>({ queryKey: ["/api/history"] });

  if (isLoading || !data) {
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 8 }).map((_, i) => (
          <Skeleton key={i} className="h-10 w-full rounded-md" />
        ))}
      </div>
    );
  }

  if (!data.available) {
    return (
      <Card data-testid="history-unavailable">
        <CardContent className="flex flex-col items-center gap-2 p-8 text-center">
          <Medal className="h-6 w-6 text-muted-foreground" />
          <p className="font-medium">History is not available yet</p>
          <p className="text-sm text-muted-foreground">Past seasons will show up here once they have been loaded.</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <h1 className="flex items-center gap-2 font-display text-xl font-semibold tracking-tight">
        <Landmark className="h-5 w-5 text-accent" /> League History
      </h1>
      <Tabs defaultValue="hall" className="flex flex-col gap-4">
        <TabsList className="grid w-full grid-cols-4" data-testid="history-tabs">
          <TabsTrigger value="hall" data-testid="tab-hall">Hall of Fame</TabsTrigger>
          <TabsTrigger value="alltime" data-testid="tab-alltime">All-Time</TabsTrigger>
          <TabsTrigger value="archive" data-testid="tab-archive">Archive</TabsTrigger>
          <TabsTrigger value="weekly" data-testid="tab-weekly">Weekly</TabsTrigger>
        </TabsList>
        <TabsContent value="hall" className="mt-0"><HallOfFame champions={data.champions} /></TabsContent>
        <TabsContent value="alltime" className="mt-0"><AllTime rows={data.allTime} note={data.note} /></TabsContent>
        <TabsContent value="archive" className="mt-0"><Archive archive={data.archive} /></TabsContent>
        <TabsContent value="weekly" className="mt-0"><WeeklyRecordsView rec={data.weeklyRecords} /></TabsContent>
      </Tabs>
    </div>
  );
}

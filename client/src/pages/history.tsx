import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Crown, Landmark, Medal, Star, Trophy, TrendingUp } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { AllTimeRow, ArchiveSeason, ChampionRow, FinishLeaderRow, HistoryCallouts, WeeklyRecords } from "@shared/history";

type HistoryResponse =
  | { available: false }
  | { available: true; note: string; champions: ChampionRow[]; allTime: AllTimeRow[]; finishLeaders: FinishLeaderRow[]; finishNote: string; callouts: HistoryCallouts; archive: ArchiveSeason[]; weeklyRecords: WeeklyRecords };

const fmt = (n: number | null | undefined, digits = 0) => (n == null ? "—" : n.toLocaleString("en-US", { maximumFractionDigits: digits, minimumFractionDigits: digits }));
const seasonsText = (years: number[]) => (years.length ? years.join(", ") : "none");

const namesText = (names: string[]) => names.join(" & ");

function CalloutCard({
  label,
  names,
  detail,
  testId,
  icon: Icon,
  className,
}: {
  label: string;
  names: string[] | null;
  detail?: string;
  testId: string;
  icon: typeof Trophy;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 rounded-lg border border-card-border bg-card p-3", className)} data-testid={testId}>
      <div className="flex items-start gap-1.5 text-xs leading-tight text-muted-foreground">
        <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
        <span>{label}</span>
      </div>
      <div className="mt-1 font-display text-base font-semibold leading-tight sm:text-lg" data-testid={`${testId}-names`}>
        {names?.length ? namesText(names) : "—"}
      </div>
      {detail && (
        <div className="mt-0.5 text-xs tabular-nums text-muted-foreground" data-testid={`${testId}-detail`}>
          {detail}
        </div>
      )}
    </div>
  );
}

function finishesDetail(stat: { value: number } | null, noun = "finish") {
  if (!stat) return undefined;
  const word = stat.value === 1 ? noun : `${noun}es`;
  return `${fmt(stat.value)} ${word}`;
}

function HistoryCalloutRow({ callouts }: { callouts: HistoryCallouts }) {
  const rc = callouts.reigningChamp;
  const cards = [
    { key: "reigning", label: "Reigning Champ", names: rc?.names ?? null, detail: rc ? `${rc.year} · ${fmt(rc.points)} pts` : undefined, icon: Trophy },
    { key: "titles", label: "Most Titles", names: callouts.mostTitles?.names ?? null, detail: callouts.mostTitles ? `${fmt(callouts.mostTitles.value)} ${callouts.mostTitles.value === 1 ? "title" : "titles"}` : undefined, icon: Crown },
    { key: "top5", label: "Most Top-5 Finishes", names: callouts.mostTop5?.names ?? null, detail: finishesDetail(callouts.mostTop5), icon: Medal },
    { key: "top10", label: "Most Top-10 Finishes", names: callouts.mostTop10?.names ?? null, detail: finishesDetail(callouts.mostTop10), icon: Star },
    { key: "points", label: "All-Time Points", names: callouts.allTimePoints?.names ?? null, detail: callouts.allTimePoints ? `${fmt(callouts.allTimePoints.value)} pts` : undefined, icon: TrendingUp },
  ] as const;
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5" data-testid="history-callouts">
      {cards.map((c) => (
        <CalloutCard key={c.key} label={c.label} names={c.names} detail={c.detail} testId={`callout-${c.key}`} icon={c.icon} className={c.key === "points" ? "max-sm:col-span-2" : undefined} />
      ))}
    </div>
  );
}

function Caption({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <p className="text-xs text-muted-foreground" data-testid={testId}>
      {children}
    </p>
  );
}

/** Table that never shrinks below its content: it scrolls sideways as a unit, with an edge fade and a hint while more is off-screen. */
function ScrollTable({ children, testId }: { children: React.ReactNode; testId?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [moreRight, setMoreRight] = useState(false);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = () => {
      setOverflows(el.scrollWidth > el.clientWidth + 1);
      setMoreRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
    };
    update();
    el.addEventListener("scroll", update, { passive: true });
    const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    ro?.observe(el);
    if (el.firstElementChild) ro?.observe(el.firstElementChild);
    window.addEventListener("resize", update);
    return () => {
      el.removeEventListener("scroll", update);
      ro?.disconnect();
      window.removeEventListener("resize", update);
    };
  }, []);
  return (
    <div className="flex flex-col gap-1" data-testid={testId}>
      {overflows && (
        <p className="text-xs text-muted-foreground sm:hidden" data-testid="scroll-hint">
          {moreRight ? "Swipe or scroll sideways for more →" : "← Scroll back for the rest"}
        </p>
      )}
      <div className="relative rounded-lg border border-card-border bg-card">
        <div ref={ref} className="overflow-x-auto rounded-lg">
          <table className="w-full min-w-max caption-bottom text-sm">{children}</table>
        </div>
        {moreRight && (
          <div aria-hidden className="pointer-events-none absolute inset-y-0 right-0 w-8 rounded-r-lg bg-gradient-to-l from-foreground/20 to-transparent" data-testid="scroll-fade" />
        )}
      </div>
    </div>
  );
}

const placeLabel = (n: number) => String(n);

function HallOfFame({ champions, finishLeaders, finishNote }: { champions: ChampionRow[]; finishLeaders: FinishLeaderRow[]; finishNote: string }) {
  const rows = [...champions].sort((a, b) => b.year - a.year);
  return (
    <div className="flex flex-col gap-6" data-testid="history-hall-of-fame">
      <div className="flex flex-col gap-2">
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
          const ch = c as Extract<ChampionRow, { topFive: unknown }>;
          return (
            <div key={c.year} className="flex gap-3 rounded-lg border border-card-border bg-card px-4 py-3" data-testid={`champion-${c.year}`}>
              <span className="w-12 shrink-0 font-display font-semibold tabular-nums">{c.year}</span>
              <ol className="flex min-w-0 flex-1 flex-col gap-0.5" data-testid={`top-five-${c.year}`}>
                {ch.topFive.map((t) => (
                  <li
                    key={t.playerId}
                    className={cn(
                      "flex items-baseline gap-2 text-sm",
                      t.place === 1 ? "font-semibold" : t.place <= 3 ? "text-foreground/90" : "text-muted-foreground",
                    )}
                    data-testid={`top-five-${c.year}-${t.playerId}`}
                  >
                    <span className="flex w-5 shrink-0 justify-center tabular-nums">
                      {t.place === 1 ? <Trophy className="h-4 w-4 text-accent" aria-label="1" /> : placeLabel(t.place)}
                    </span>
                    <span className="min-w-0 flex-1 truncate" data-testid={t.place === 1 ? `champion-name-${c.year}` : undefined}>{t.player}</span>
                    <span className="whitespace-nowrap tabular-nums">{fmt(t.totalPoints)} pts</span>
                  </li>
                ))}
                {ch.topFive.length === 0 && <li className="text-sm text-muted-foreground">No results</li>}
              </ol>
            </div>
          );
        })}
      </div>
      <FinishLeaders rows={finishLeaders} note={finishNote} />
    </div>
  );
}

type FinishSort = "top3" | "top5" | "top10" | "titles";

function FinishLeaders({ rows, note }: { rows: FinishLeaderRow[]; note: string }) {
  const [sort, setSort] = useState<FinishSort | null>(null);
  const sorted = useMemo(() => {
    if (!sort) return rows; // server order: top-3, top-5, top-10, titles, name
    return [...rows].sort((a, b) => b[sort] - a[sort] || b.top3 - a.top3 || b.top5 - a.top5 || b.top10 - a.top10 || b.titles - a.titles || a.player.localeCompare(b.player));
  }, [rows, sort]);
  const active = sort ?? "top3";
  const head = (key: FinishSort, label: string) => (
    <TableHead className="whitespace-nowrap text-right">
      <button type="button" onClick={() => setSort(key)} className={cn("font-medium hover:text-foreground", active === key && "text-foreground underline underline-offset-4")} data-testid={`sort-finish-${key}`}>
        {label}
      </button>
    </TableHead>
  );
  const num = (n: number, key: FinishSort) => (
    <TableCell className={cn("whitespace-nowrap text-right tabular-nums", active === key && "font-semibold", n === 0 && "text-muted-foreground")}>{n || "—"}</TableCell>
  );
  return (
    <section className="flex flex-col gap-2" data-testid="history-finish-leaders">
      <h2 className="font-display text-base font-semibold">Career finishes</h2>
      <Caption testId="finish-note">{note}</Caption>
      <ScrollTable testId="finish-table">
        <TableHeader>
          <TableRow>
            <TableHead className="whitespace-nowrap">Player</TableHead>
            {head("top3", "Top 3")}
            {head("top5", "Top 5")}
            {head("top10", "Top 10")}
            {head("titles", "Titles")}
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((r, i) => (
            <TableRow key={r.playerId} data-testid={`row-finish-${r.playerId}`} className={cn(i < 3 && !sort && r.top3 > 0 && "bg-accent/5")}>
              <TableCell className="whitespace-nowrap font-medium">{r.player}</TableCell>
              {num(r.top3, "top3")}
              {num(r.top5, "top5")}
              {num(r.top10, "top10")}
              {num(r.titles, "titles")}
            </TableRow>
          ))}
        </TableBody>
      </ScrollTable>
      <Caption>Tap a column heading to sort.</Caption>
    </section>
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
    <TableHead className="whitespace-nowrap text-right">
      <button type="button" onClick={() => setSort(key)} className={cn("font-medium hover:text-foreground", sort === key && "text-foreground underline underline-offset-4")} data-testid={`sort-${key}`}>
        {label}
      </button>
    </TableHead>
  );
  return (
    <div className="flex flex-col gap-3" data-testid="history-all-time">
      <Caption testId="history-note">{note}</Caption>
      <ScrollTable testId="all-time-table">
          <TableHeader>
            <TableRow>
              <TableHead className="whitespace-nowrap">Player</TableHead>
              {head("titles", "Titles")}
              {head("seasonsPlayed", "Seasons")}
              {head("careerPoints", "Career pts")}
              {head("avgPoints", "Avg pts")}
              <TableHead className="whitespace-nowrap text-right">Best</TableHead>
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
                <TableCell className="whitespace-nowrap text-right tabular-nums">{r.titles || "—"}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">
                  {r.seasonsPlayed}
                  {r.partialSeasons > 0 && <span title="Includes partial seasons (withdrawn)"> *</span>}
                </TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{fmt(r.careerPoints)}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{fmt(r.avgPoints, 1)}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{r.bestFinish ?? "—"}</TableCell>
                <TableCell className="whitespace-nowrap text-right tabular-nums">{fmt(r.avgFinish, 1)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
      </ScrollTable>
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
        <ScrollTable testId="archive-table">
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                <TableHead>Player</TableHead>
                <TableHead className="whitespace-nowrap text-right">Total</TableHead>
                {showSplit && <TableHead className="whitespace-nowrap text-right">Regular</TableHead>}
                {showSplit && <TableHead className="whitespace-nowrap text-right">Playoff</TableHead>}
                {showPayout && <TableHead className="whitespace-nowrap text-right">Payout</TableHead>}
              </TableRow>
            </TableHeader>
            <TableBody>
              {season.standings.map((r, i) => (
                <TableRow key={`${r.player}-${i}`} data-testid={`row-archive-${season.year}-${i}`}>
                  <TableCell className="whitespace-nowrap tabular-nums">{r.rank}</TableCell>
                  <TableCell className="whitespace-nowrap font-medium">
                    {r.player}
                    {r.withdrawn && <Badge variant="outline" className="ml-2">withdrew</Badge>}
                  </TableCell>
                  <TableCell className="whitespace-nowrap text-right font-medium tabular-nums">{fmt(r.total)}</TableCell>
                  {showSplit && <TableCell className="whitespace-nowrap text-right tabular-nums">{fmt(r.regular)}</TableCell>}
                  {showSplit && <TableCell className="whitespace-nowrap text-right tabular-nums">{fmt(r.playoff)}</TableCell>}
                  {showPayout && <TableCell className="whitespace-nowrap text-right tabular-nums">{r.payout != null ? `$${fmt(r.payout, r.payout % 1 ? 2 : 0)}` : "—"}</TableCell>}
                </TableRow>
              ))}
            </TableBody>
        </ScrollTable>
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
      <div className="flex flex-col gap-4">
        <Skeleton className="h-7 w-48" />
        <div className="grid grid-cols-2 gap-2 lg:grid-cols-5">
          {Array.from({ length: 5 }).map((_, i) => (
            <Skeleton key={i} className="h-20 w-full rounded-lg" />
          ))}
        </div>
        {Array.from({ length: 6 }).map((_, i) => (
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
      <HistoryCalloutRow callouts={data.callouts} />
      <Tabs defaultValue="hall" className="flex flex-col gap-4">
        <TabsList className="grid w-full grid-cols-4" data-testid="history-tabs">
          <TabsTrigger value="hall" data-testid="tab-hall">Hall of Fame</TabsTrigger>
          <TabsTrigger value="alltime" data-testid="tab-alltime">All-Time</TabsTrigger>
          <TabsTrigger value="archive" data-testid="tab-archive">Archive</TabsTrigger>
          <TabsTrigger value="weekly" data-testid="tab-weekly">Weekly</TabsTrigger>
        </TabsList>
        <TabsContent value="hall" className="mt-0"><HallOfFame champions={data.champions} finishLeaders={data.finishLeaders} finishNote={data.finishNote} /></TabsContent>
        <TabsContent value="alltime" className="mt-0"><AllTime rows={data.allTime} note={data.note} /></TabsContent>
        <TabsContent value="archive" className="mt-0"><Archive archive={data.archive} /></TabsContent>
        <TabsContent value="weekly" className="mt-0"><WeeklyRecordsView rec={data.weeklyRecords} /></TabsContent>
      </Tabs>
    </div>
  );
}

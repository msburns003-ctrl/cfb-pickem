import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Check, ChevronDown, Sparkles, Trophy, X } from "lucide-react";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/lib/auth";
import { cn } from "@/lib/utils";
import type {
  CristoBallOpenPick,
  CristoBallProgressItem,
  CristoBallProgressPlayer,
  CristoBallProgressResponse,
} from "@shared/cristoball-progress";

const pts = (n: number) => `${n} ${n === 1 ? "pt" : "pts"}`;

/** "Heisman (3), champion (5), Final Four (8), 5 season questions (5)" */
function describeOpen(data: CristoBallProgressResponse): string {
  const names: Record<string, string> = { heisman: "Heisman", champion: "champion", finalFour: "Final Four" };
  const parts: string[] = [];
  const season: CristoBallProgressItem[] = [];
  const open = data.sections.flatMap((sec) => sec.items).filter((item) => item.status !== "decided");
  for (const id of ["heisman", "champion", "finalFour"]) {
    const item = open.find((i) => i.id === id);
    if (item) parts.push(`${names[id]} (${item.points * (item.slots - item.decidedSlots)})`);
  }
  season.push(...open.filter((i) => !(i.id in names)));
  if (season.length > 0) {
    const p = season.reduce((n, i) => n + i.points, 0);
    parts.push(`${season.length} season question${season.length === 1 ? "" : "s"} (${p})`);
  }
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

function Summary({ data }: { data: CristoBallProgressResponse }) {
  const { summary, players } = data;
  const openSummary = describeOpen(data);
  const leaders = players.filter((p) => p.rank === 1);
  const questionPct = (summary.decided / summary.total) * 100;
  const pointsPct = (summary.decidedPoints / summary.totalPoints) * 100;
  return (
    <Card data-testid="card-progress-summary">
      <CardContent className="flex flex-col gap-4 py-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm text-muted-foreground">Questions decided</span>
              <span className="font-display text-lg font-semibold" data-testid="text-questions-decided">
                {summary.decided} <span className="text-sm font-normal text-muted-foreground">of {summary.total}</span>
              </span>
            </div>
            <Progress value={questionPct} className="h-2 [&>div]:bg-accent" />
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-sm text-muted-foreground">Points decided</span>
              <span className="font-display text-lg font-semibold" data-testid="text-points-decided">
                {summary.decidedPoints} <span className="text-sm font-normal text-muted-foreground">of {summary.totalPoints}</span>
              </span>
            </div>
            <Progress value={pointsPct} className="h-2 [&>div]:bg-accent" />
          </div>
        </div>
        <p className="text-sm" data-testid="text-points-left">
          <span className="font-medium">{pts(summary.remainingPoints)} still up for grabs</span>
          {openSummary && <span className="text-muted-foreground">: {openSummary}.</span>}
        </p>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-sm text-muted-foreground">
          {leaders.length > 0 && (
            <span className="flex items-center gap-1.5">
              <Trophy className="h-4 w-4 text-accent" />
              <span>
                Leading: <span className="font-medium text-foreground">{leaders.map((l) => l.name).join(", ")}</span> with {pts(leaders[0].points)}
              </span>
            </span>
          )}
          <span data-testid="text-alive-count">
            {summary.aliveForFirstCount} of {summary.playerCount} still alive for 1st
          </span>
        </div>
      </CardContent>
    </Card>
  );
}

function PickChip({ pick, hideLabel = false }: { pick: CristoBallOpenPick; hideLabel?: boolean }) {
  return (
    <li className={cn("flex items-start gap-3 py-0.5 text-sm", hideLabel ? "justify-start" : "justify-between")}>
      {!hideLabel && <span className="text-muted-foreground">{pick.label}</span>}
      <span
        className={cn(
          "flex shrink-0 items-center gap-1 text-right font-medium",
          pick.alive ? "text-green-600 dark:text-green-400" : "text-red-600/80 line-through decoration-1 dark:text-red-400/80",
        )}
      >
        {pick.alive ? <Check className="h-3 w-3" /> : <X className="h-3 w-3" />}
        {pick.pick}
      </span>
    </li>
  );
}

function PlayerRow({ player, total, isMe }: { player: CristoBallProgressPlayer; total: number; isMe: boolean }) {
  const [open, setOpen] = useState(false);
  const nowPct = (player.points / total) * 100;
  const maxPct = (player.maxPoints / total) * 100;
  const groups: { title: string; picks: CristoBallOpenPick[] }[] = [
    { title: "Heisman", picks: player.openPicks.filter((p) => p.section === "heisman") },
    { title: "Champion", picks: player.openPicks.filter((p) => p.section === "champion") },
    { title: "Final Four", picks: player.openPicks.filter((p) => p.section === "finalFour") },
    { title: "Season questions", picks: player.openPicks.filter((p) => p.section === "season") },
  ].filter((g) => g.picks.length > 0);
  return (
    <li className={cn("border-b border-border last:border-0", isMe && "bg-accent/10")} data-testid={`row-progress-${player.userId}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="grid w-full grid-cols-[1.75rem_1fr_2.5rem_2.5rem_1rem] items-center gap-x-2 px-3 py-2.5 text-left hover-elevate"
      >
        <span className="text-sm tabular-nums text-muted-foreground">{player.rank}</span>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{player.name}</span>
            {isMe && <Badge variant="outline" className="px-1.5 py-0 text-[10px]">You</Badge>}
            {!player.aliveForFirst && <span className="shrink-0 text-[11px] text-muted-foreground">out of 1st</span>}
          </span>
          <span className="mt-1.5 block h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden>
            <span className="relative block h-full">
              <span className="absolute inset-y-0 left-0 rounded-full bg-accent/35" style={{ width: `${maxPct}%` }} />
              <span className="absolute inset-y-0 left-0 rounded-full bg-accent" style={{ width: `${nowPct}%` }} />
            </span>
          </span>
        </span>
        <span className="text-right font-display text-base font-semibold tabular-nums">{player.points}</span>
        <span className="text-right text-sm tabular-nums text-muted-foreground">{player.maxPoints}</span>
        <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", open && "rotate-180")} />
      </button>
      {open && (
        <div className="grid gap-x-8 gap-y-3 px-3 pb-3 pl-[2.75rem] sm:grid-cols-2" data-testid={`detail-progress-${player.userId}`}>
          {groups.map((g) => (
            <div key={g.title}>
              <p className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{g.title}</p>
              <ul>
                {g.picks.map((p, i) => (
                  <PickChip key={`${p.label}-${i}`} pick={p} hideLabel={g.title === "Final Four" || g.title === "Heisman" || g.title === "Champion"} />
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}
    </li>
  );
}

function Standings({ data, myId }: { data: CristoBallProgressResponse; myId: number | undefined }) {
  return (
    <Card data-testid="card-progress-standings">
      <CardHeader className="pb-2">
        <CardTitle className="text-base">Cristo-Ball standings</CardTitle>
        <CardDescription>
          Max is points now plus every open question that player can still win. Tap a name to see what they have in play.
        </CardDescription>
        <div className="flex flex-wrap gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="inline-block h-1.5 w-5 rounded-full bg-accent" /> Points now</span>
          <span className="flex items-center gap-1.5"><span className="inline-block h-1.5 w-5 rounded-full bg-accent/35" /> Still possible</span>
        </div>
      </CardHeader>
      <CardContent className="px-0 pb-2">
        <div className="grid grid-cols-[1.75rem_1fr_2.5rem_2.5rem_1rem] gap-x-2 px-3 pb-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground">
          <span>#</span>
          <span>Player</span>
          <span className="text-right">Now</span>
          <span className="text-right">Max</span>
          <span />
        </div>
        <ul>
          {data.players.map((p) => (
            <PlayerRow key={p.userId} player={p} total={data.summary.totalPoints} isMe={p.userId === myId} />
          ))}
        </ul>
        {data.summary.noEntryCount > 0 && (
          <p className="px-3 pt-2 text-xs text-muted-foreground">
            {data.summary.noEntryCount} {data.summary.noEntryCount === 1 ? "member" : "members"} didn't turn in Cristo-Ball picks.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

function OpenQuestion({ item }: { item: CristoBallProgressItem }) {
  const counts = (item.pickCounts ?? []).filter((c) => c.count > 0 || c.alive);
  const yesNo = counts.length === 2 && counts.every((c) => c.label === "Yes" || c.label === "No");
  // Picks that can't win anymore (not in the playoff, not a finalist) go in a note,
  // so their big numbers don't shrink the bars for the answers still alive.
  const outLabels = new Set(["Not in the playoff", "Not a finalist"]);
  const out = yesNo ? [] : counts.filter((c) => outLabels.has(c.label) && c.count > 0);
  const shown = yesNo ? counts : counts.filter((c) => c.count > 0 && !outLabels.has(c.label));
  const biggest = Math.max(1, ...shown.map((c) => c.count));
  return (
    <div className="flex flex-col gap-2 border-b border-border pb-4 last:border-0 last:pb-0" data-testid={`open-${item.id}`}>
      <div className="flex items-start justify-between gap-2">
        <span className="text-sm font-medium">{item.label}</span>
        <Badge variant="outline" className="shrink-0">
          {item.slots > 1 ? `${item.points} pts each` : pts(item.points)}
        </Badge>
      </div>
      {item.status === "partial" && item.actual && <p className="text-xs text-muted-foreground">In so far: {item.actual}</p>}
      {item.note && <p className="text-xs text-muted-foreground">{item.note}</p>}
      {shown.length > 0 && (
        <ul className="flex flex-col gap-1">
          {shown.map((c) => (
            <li key={c.label} className={cn("grid grid-cols-[minmax(0,9rem)_1fr_1.75rem] items-center gap-2 text-sm", !c.alive && "opacity-55")}>
              <span className="truncate">
                {c.label}
                {!c.alive && yesNo && <span className="ml-1 text-[11px] text-muted-foreground">(ruled out)</span>}
              </span>
              <span className="h-2 overflow-hidden rounded-full bg-muted">
                <span
                  className={cn("block h-full rounded-full", c.alive ? "bg-accent" : "bg-muted-foreground/40")}
                  style={{ width: `${(c.count / biggest) * 100}%` }}
                />
              </span>
              <span className="text-right tabular-nums text-muted-foreground">{c.count}</span>
            </li>
          ))}
        </ul>
      )}
      {out.map((c) => (
        <p key={c.label} className="text-xs text-muted-foreground">
          {c.count} {c.count === 1 ? "pick" : "picks"} {c.label.toLowerCase()}
        </p>
      ))}
    </div>
  );
}

function StillOpen({ data }: { data: CristoBallProgressResponse }) {
  const order = ["heisman", "champion", "finalFour"];
  const open = data.sections
    .flatMap((s) => s.items)
    .filter((i) => i.status !== "decided")
    .sort((a, b) => {
      const ia = order.indexOf(a.id);
      const ib = order.indexOf(b.id);
      return (ia === -1 ? order.length : ia) - (ib === -1 ? order.length : ib);
    });
  if (open.length === 0) return null;
  return (
    <Card data-testid="card-progress-open">
      <CardHeader className="pb-3">
        <CardTitle className="text-base">Still open ({open.length})</CardTitle>
        <CardDescription>How many players picked each answer. Faded answers can't win anymore.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {open.map((i) => (
          <OpenQuestion key={i.id} item={i} />
        ))}
      </CardContent>
    </Card>
  );
}

function Decided({ data }: { data: CristoBallProgressResponse }) {
  const sections = data.sections
    .map((s) => ({ ...s, items: s.items.filter((i) => i.status === "decided") }))
    .filter((s) => s.items.length > 0);
  if (sections.length === 0) return null;
  return (
    <Card data-testid="card-progress-decided">
      <CardHeader className="pb-1">
        <CardTitle className="text-base">Decided</CardTitle>
        <CardDescription>The real answers so far, and how many players got each one.</CardDescription>
      </CardHeader>
      <CardContent>
        <Accordion type="multiple">
          {sections.map((s) => (
            <AccordionItem key={s.key} value={s.key}>
              <AccordionTrigger className="py-3 text-sm">
                <span>
                  {s.title} <span className="font-normal text-muted-foreground">· {s.items.length} decided</span>
                </span>
              </AccordionTrigger>
              <AccordionContent>
                <ul className="flex flex-col">
                  {s.items.map((i) => (
                    <li key={i.id} className="flex items-start justify-between gap-3 border-b border-border/60 py-2 last:border-0 text-sm">
                      <span className="min-w-0">
                        <span className="block">{i.label}</span>
                        {i.correctCount !== null && (
                          <span className="text-xs text-muted-foreground">
                            {i.correctCount} of {i.answeredCount} got it
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-right font-medium text-green-600 dark:text-green-400">{i.actual}</span>
                    </li>
                  ))}
                </ul>
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </CardContent>
    </Card>
  );
}

export function CristoBallProgress() {
  const { user } = useAuth();
  const { data, isLoading, error } = useQuery<CristoBallProgressResponse>({ queryKey: ["/api/cristoball/progress"] });

  if (isLoading) {
    return (
      <div className="flex flex-col gap-3">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-32 w-full rounded-lg" />
        ))}
      </div>
    );
  }
  if (error || !data) {
    return (
      <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground" data-testid="text-progress-error">
        {error instanceof Error ? error.message : "Couldn't load Cristo-Ball progress."}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-6" data-testid="cristoball-progress">
      <div>
        <h1 className="font-display text-xl font-semibold tracking-tight flex items-center gap-2">
          <Sparkles className="h-5 w-5 text-accent" /> Cristo-Ball {data.seasonYear} progress
        </h1>
        <p className="text-sm text-muted-foreground">Where every question stands and who can still win.</p>
      </div>
      <Summary data={data} />
      <Standings data={data} myId={user?.id} />
      <StillOpen data={data} />
      <Decided data={data} />
    </div>
  );
}

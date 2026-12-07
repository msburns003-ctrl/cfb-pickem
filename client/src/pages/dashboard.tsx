import { useMemo, useRef, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { GameCard } from "@/components/GameCard";
import { UpsetPickPanel } from "@/components/UpsetPickPanel";
import { PlayerProps } from "@/components/PlayerProps";
import { CountdownTimer } from "@/components/CountdownTimer";
import { Skeleton } from "@/components/ui/skeleton";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useNow } from "@/hooks/use-now";
import { useLiveScores } from "@/hooks/use-live-scores";
import { canToggleLock, revertPick, singlePickRequest, withOptimisticPick } from "@/lib/pick-save";
import { tallyWeek } from "@/lib/projection";
import { WeekSummary, type SeasonStanding } from "@/components/WeekSummary";
import { WeekRecap } from "@/components/WeekRecap";
import { useConsensus, useTeamInfo } from "@/hooks/use-team-info";
import { InstallAppBanner } from "@/components/InstallAppCard";
import { useAuth } from "@/lib/auth";
import { formatEastern } from "@/lib/time";
import type { Game, Pick, Prop, PropPick, PropSelection, UpsetPick, Week } from "@shared/schema";

interface DashboardResponse {
  week: Week;
  games: Game[];
  availableForUpset: Game[];
  myPicks: Pick[];
  myUpsetPick: UpsetPick | null;
  props: (Prop & { lockTime: string })[]; // lockTime: when this prop locks (ISO)
  myPropPicks: PropPick[];
  propLockTime: string; // the latest any prop can lock (override or pick deadline, ISO)
  deadlinePassed: boolean;
  locked: boolean;
}

function useWeeksList() {
  return useQuery<{ weeks: Week[] }>({ queryKey: ["/api/weeks"] });
}

export default function DashboardPage() {
  const { toast } = useToast();
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const { data: weeksData } = useWeeksList();
  const [selectedWeekId, setSelectedWeekId] = useState<number | null>(null);

  const weeks = weeksData?.weeks ?? [];
  // Default to the open week, else the latest week members can see (a new
  // week sits hidden in Setup until the admin opens it).
  const latestVisibleWeek = weeks.find((w) => w.status !== "setup") ?? null;
  const activeWeekId = selectedWeekId ?? weeks.find((w) => w.status === "open")?.id ?? latestVisibleWeek?.id ?? weeks[0]?.id ?? null;

  const { data, isLoading } = useQuery<DashboardResponse>({
    queryKey: [`/api/weeks/${activeWeekId}/dashboard`],
    enabled: !!activeWeekId,
  });

  // The server only reports week-level `locked` as of when the dashboard was
  // fetched, and each game also locks at its own kickoff. Re-check both on a
  // timer so a tap the server would reject is never sent.
  const now = useNow();
  const weekLocked = !!data && (data.locked || now >= new Date(data.week.pickDeadline).getTime());
  const hasKickedOff = (game: Game) => now >= new Date(game.kickoff).getTime();
  const upsetGame = data?.myUpsetPick
    ? [...data.games, ...data.availableForUpset].find((g) => g.id === data.myUpsetPick!.gameId)
    : undefined;
  const teamInfo = useTeamInfo(activeWeekId);
  const split = useConsensus(activeWeekId, !!data?.games.some((g) => hasKickedOff(g)));
  const liveScores = useLiveScores(activeWeekId, [...(data?.games ?? []), ...(upsetGame ? [upsetGame] : [])], now);
  const { data: standingsData } = useQuery<{ rows: { userId: number; rank: number; totalPoints: number }[] }>({
    queryKey: ["/api/standings"],
  });

  // Game picks save as soon as a team is tapped (POST /api/weeks/:id/picks,
  // one game at a time). The dashboard cache is updated first so the screen
  // reacts instantly. Per game, one request runs at a time; taps made while it
  // is in flight only remember the latest team, which is sent next (latest
  // tap wins). If a save fails, that game goes back to its last saved pick.
  const dashKey = [`/api/weeks/${activeWeekId}/dashboard`];
  const pickSaves = useRef(
    new Map<number, { saved: Pick | undefined; sent: string; next: string | null; done: Promise<void> }>(),
  );

  const patchMyPicks = (fn: (picks: Pick[]) => Pick[]) =>
    queryClient.setQueryData<DashboardResponse>(dashKey, (d) => (d ? { ...d, myPicks: fn(d.myPicks) } : d));

  const savePick = async (gameId: number, team: string) => {
    const weekId = activeWeekId!;
    const saves = pickSaves.current;
    const inFlight = saves.get(gameId);
    if (inFlight) {
      // Show the new tap now; it is sent when the current request finishes.
      inFlight.next = team;
      patchMyPicks((picks) => withOptimisticPick(picks, gameId, team, user?.id ?? 0));
      return;
    }
    const entry = {
      saved: queryClient.getQueryData<DashboardResponse>(dashKey)?.myPicks.find((p) => p.gameId === gameId),
      sent: team,
      next: null as string | null,
      done: Promise.resolve(),
    };
    saves.set(gameId, entry);
    entry.done = (async () => {
      // Stop a refetch that started earlier from overwriting what was just tapped.
      await queryClient.cancelQueries({ queryKey: dashKey });
      patchMyPicks((picks) => withOptimisticPick(picks, gameId, entry.next ?? entry.sent, user?.id ?? 0));
      try {
        for (;;) {
          const req = singlePickRequest(weekId, gameId, entry.sent);
          const res = await apiRequest(req.method, req.url, req.body);
          const { pick } = (await res.json()) as { pick: Pick };
          entry.saved = pick;
          if (entry.next === null || entry.next === entry.sent) break;
          entry.sent = entry.next;
          entry.next = null;
        }
      } catch (err) {
        patchMyPicks((picks) => revertPick(picks, gameId, entry.saved));
        toast({ title: "Couldn't save your pick", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
      } finally {
        saves.delete(gameId);
        // Reconcile with the server (real ids, locks) once nothing is in flight,
        // so a refetch can't overwrite another game's tap that hasn't landed.
        if (saves.size === 0) queryClient.invalidateQueries({ queryKey: dashKey });
      }
    })();
  };

  const upsetMutation = useMutation({
    mutationFn: async (gameId: number) => {
      const res = await apiRequest("POST", `/api/weeks/${activeWeekId}/upset-pick`, { gameId });
      return res.json();
    },
    // Optimistic upset pick: mark the chosen game as the user's underdog
    // pick in the dashboard cache immediately so the UI updates without
    // waiting for the network. Rolls back on error.
    onMutate: async (gameId) => {
      const dashKey = [`/api/weeks/${activeWeekId}/dashboard`];
      await queryClient.cancelQueries({ queryKey: dashKey });
      const previous = queryClient.getQueryData<DashboardResponse>(dashKey);
      if (previous) {
        const game = previous.availableForUpset.find((g) => g.id === gameId);
        if (game) {
          const underdogTeam =
            game.favoriteTeam === game.awayTeam ? game.homeTeam : game.awayTeam;
          const optimistic: UpsetPick = {
            id: -Date.now(),
            userId: previous.myPicks[0]?.userId ?? 0,
            weekId: activeWeekId!,
            gameId: game.id,
            underdogTeam,
            favoriteTeam: game.favoriteTeam,
            spread: game.spread,
            result: "pending",
            pointsEarned: 0,
            submittedAt: new Date().toISOString(),
          };
          queryClient.setQueryData<DashboardResponse>(dashKey, {
            ...previous,
            myUpsetPick: optimistic,
          });
        }
      }
      return { previous };
    },
    onSuccess: () => {
      toast({ title: "Underdog pick locked in" });
    },
    // Same reconciliation as the props save: check whether the write
    // actually landed before reporting a scary error. If reconciliation
    // itself fails (e.g. fully offline), roll back to the pre-mutation
    // snapshot captured in onMutate.
    onError: async (err, gameId, ctx) => {
      try {
        // staleTime: 0 forces a real network request. Without it fetchQuery
        // hands back the optimistic patch from onMutate (it counts as fresh
        // data), so a failed save looked like it had gone through.
        const fresh = await queryClient.fetchQuery<DashboardResponse>({
          queryKey: [`/api/weeks/${activeWeekId}/dashboard`],
          staleTime: 0,
        });
        // Server truth replaces the optimistic patch either way — if the
        // upset pick didn't actually land, this correctly clears it instead
        // of leaving the optimistic (wrong) pick displayed.
        queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], fresh);
        if (fresh.myUpsetPick?.gameId === gameId) {
          toast({ title: "Underdog pick locked in", description: "Your connection dropped right after saving, but we double-checked — it made it through." });
        } else {
          toast({
            title: "Couldn't save pick",
            description: err instanceof Error ? err.message : "Check your connection and try again.",
            variant: "destructive",
          });
        }
      } catch {
        if (ctx?.previous) {
          queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], ctx.previous);
        }
        toast({ title: "Couldn't save pick", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
      }
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/weeks/${activeWeekId}/dashboard`] });
    },
  });

  // Lock of the Week: set, move or clear the one pick marked as your lock.
  // The server enforces the rules; this just updates the screen right away
  // and puts it back if the request fails.
  const lockMutation = useMutation({
    mutationFn: async (gameId: number | null) => {
      if (gameId == null) return apiRequest("DELETE", `/api/weeks/${activeWeekId}/lock-pick`);
      return apiRequest("POST", `/api/weeks/${activeWeekId}/lock-pick`, { gameId });
    },
    onMutate: async (gameId) => {
      const dashKey = [`/api/weeks/${activeWeekId}/dashboard`];
      await queryClient.cancelQueries({ queryKey: dashKey });
      const previous = queryClient.getQueryData<DashboardResponse>(dashKey);
      if (previous) {
        queryClient.setQueryData<DashboardResponse>(dashKey, {
          ...previous,
          myPicks: previous.myPicks.map((p) => ({ ...p, isLock: p.gameId === gameId })),
        });
      }
      return { previous };
    },
    onError: (err, _gameId, ctx) => {
      if (ctx?.previous) queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], ctx.previous);
      toast({ title: "Couldn't change your lock", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/weeks/${activeWeekId}/dashboard`] });
    },
  });

  // Wager games: set how many points (1-5) to risk on the pick. Saved on its
  // own, like the lock, once the team's save has landed. The server enforces
  // the range and the kickoff lock; this updates the screen right away and puts
  // it back if the request fails.
  const wagerMutation = useMutation({
    mutationFn: async ({ gameId, wager }: { gameId: number; wager: number }) => {
      await pickSaves.current.get(gameId)?.done;
      return apiRequest("POST", `/api/weeks/${activeWeekId}/wager`, { gameId, wager });
    },
    onMutate: async ({ gameId, wager }) => {
      const dashKey = [`/api/weeks/${activeWeekId}/dashboard`];
      await queryClient.cancelQueries({ queryKey: dashKey });
      const previous = queryClient.getQueryData<DashboardResponse>(dashKey);
      if (previous) {
        queryClient.setQueryData<DashboardResponse>(dashKey, {
          ...previous,
          myPicks: previous.myPicks.map((p) => (p.gameId === gameId ? { ...p, wager } : p)),
        });
      }
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], ctx.previous);
      toast({ title: "Couldn't save your wager", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/weeks/${activeWeekId}/dashboard`] });
    },
  });

  // Player props save as soon as Over/Under is tapped (changeable until the
  // props lock). Optimistic, rolled back if the server says no.
  const propMutation = useMutation({
    mutationFn: async ({ propId, selection }: { propId: number; selection: PropSelection }) =>
      apiRequest("POST", `/api/props/${propId}/pick`, { selection }),
    onMutate: async ({ propId, selection }) => {
      const dashKey = [`/api/weeks/${activeWeekId}/dashboard`];
      await queryClient.cancelQueries({ queryKey: dashKey });
      const previous = queryClient.getQueryData<DashboardResponse>(dashKey);
      if (previous) {
        const others = previous.myPropPicks.filter((p) => p.propId !== propId);
        const existing = previous.myPropPicks.find((p) => p.propId === propId);
        queryClient.setQueryData<DashboardResponse>(dashKey, {
          ...previous,
          myPropPicks: [
            ...others,
            existing
              ? { ...existing, selection }
              : { id: -Date.now(), propId, userId: user?.id ?? 0, selection, isCorrect: null, pointsEarned: null, submittedAt: new Date().toISOString() },
          ],
        });
      }
      return { previous };
    },
    onError: (err, _vars, ctx) => {
      if (ctx?.previous) queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], ctx.previous);
      toast({ title: "Couldn't save your prop pick", description: err instanceof Error ? err.message : undefined, variant: "destructive" });
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/weeks/${activeWeekId}/dashboard`] });
    },
  });

  const picksByGame = useMemo(() => {
    const map = new Map<number, Pick>();
    data?.myPicks.forEach((p) => map.set(p.gameId, p));
    return map;
  }, [data]);

  const upsetEnabled = data?.week.upsetPickEnabled !== false;
  const lockEnabled = data?.week.lockOfWeekEnabled === true;
  const myLockPick = lockEnabled ? data?.myPicks.find((p) => p.isLock) : undefined;
  // A lock whose game has kicked off is frozen: it can't be moved or cleared.
  const lockGame = myLockPick ? data?.games.find((g) => g.id === myLockPick.gameId) : undefined;
  const lockFrozen = !!lockGame && hasKickedOff(lockGame);

  const tally = data
    ? tallyWeek(
        data.games,
        Object.fromEntries(data.myPicks.map((p) => [p.gameId, p])),
        data.myPicks.reduce((sum, p) => sum + (p.pointsEarned ?? 0), 0) +
          (data.myUpsetPick?.pointsEarned ?? 0) +
          (data.myPropPicks ?? []).reduce((sum, p) => sum + (p.pointsEarned ?? 0), 0),
        data.myUpsetPick && { ...data.myUpsetPick, game: upsetGame },
        liveScores,
        lockEnabled,
      )
    : null;
  // Only worth showing once something has started or been graded.
  const showSummary =
    !!tally &&
    (tally.wins + tally.losses + tally.liveWinning + tally.liveLosing + tally.liveEven > 0 || tally.upsetLive !== null || tally.officialPoints !== 0);
  // Recap the latest week once it's final, until the next week opens.
  const showRecap = data?.week.status === "graded" && data.week.id === latestVisibleWeek?.id;
  const myStanding = standingsData?.rows.find((r) => r.userId === user?.id);
  const season: SeasonStanding | null = myStanding
    ? {
        rank: myStanding.rank,
        tied: standingsData!.rows.filter((r) => r.rank === myStanding.rank).length > 1,
        memberCount: standingsData!.rows.length,
        totalPoints: myStanding.totalPoints,
      }
    : null;

  const submittedCount = data?.myPicks.length ?? 0;
  const totalGames = data?.games.length ?? 0;

  // Lock of the Week: wait for the game's pick save (if any) so the server
  // sees the pick before the lock request.
  const toggleLock = async (game: Game) => {
    await pickSaves.current.get(game.id)?.done;
    lockMutation.mutate(picksByGame.get(game.id)?.isLock ? null : game.id);
  };

  if (!weeks.length) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
        No weeks have been set up yet. Check back once your commissioner opens the week.
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <InstallAppBanner />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight" data-testid="text-week-label">
            {data?.week.label ?? "This Week"}
          </h1>
          {data && (
            <p className="text-sm text-muted-foreground">
              {submittedCount}/{totalGames} picks saved
              {upsetEnabled && (data.myUpsetPick ? " · underdog pick in" : " · underdog pick still open")}
              {lockEnabled && (myLockPick ? " · lock set" : " · no lock yet")}
            </p>
          )}
        </div>
        <div className="flex items-center gap-3">
          {data && !weekLocked && (
            <div className="text-sm">
              Locks in <CountdownTimer deadline={data.week.pickDeadline} />
              <span className="ml-1 text-xs text-muted-foreground">
                ({formatEastern(data.week.pickDeadline, { weekday: "short", hour: "numeric", minute: "2-digit" })})
              </span>
            </div>
          )}
          {weeks.length > 1 && (
            <Select value={String(activeWeekId ?? "")} onValueChange={(v) => setSelectedWeekId(Number(v))}>
              <SelectTrigger className="w-40" data-testid="select-week">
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
          )}
        </div>
      </div>

      {isLoading || !data ? (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 4 }).map((_, i) => (
            <Skeleton key={i} className="h-28 w-full rounded-lg" />
          ))}
        </div>
      ) : (
        <>
          {showRecap && <WeekRecap week={data.week} userId={user?.id} myPicks={data.myPicks} myUpsetPick={data.myUpsetPick} />}
          {showSummary && !showRecap && tally && <WeekSummary tally={tally} upsetPick={data.myUpsetPick} season={season} />}
          {weekLocked && data.week.status === "open" && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              Picks are locked for this week. Check back once results are graded.
            </p>
          )}
          <div className="flex flex-col gap-3">
            {data.games.map((game) => {
              const kickedOff = hasKickedOff(game);
              const selectedTeam = picksByGame.get(game.id)?.selectedTeam ?? null;
              return (
                <GameCard
                  key={game.id}
                  game={game}
                  pick={picksByGame.get(game.id)}
                  selectedTeam={selectedTeam}
                  locked={weekLocked || kickedOff}
                  kickedOff={kickedOff && !weekLocked}
                  live={liveScores[game.id]}
                  teamInfo={teamInfo}
                  split={split[game.id]}
                  onSelect={(team) => {
                    if (!weekLocked && !kickedOff && team !== selectedTeam) void savePick(game.id, team);
                  }}
                  lockEnabled={lockEnabled}
                  canToggleLock={canToggleLock({
                    lockEnabled,
                    weekLocked,
                    kickedOff,
                    lockFrozen,
                    hasPick: !!picksByGame.get(game.id),
                  })}
                  lockPending={lockMutation.isPending}
                  onToggleLock={() => void toggleLock(game)}
                  wagerPending={wagerMutation.isPending}
                  onWager={(wager) => wagerMutation.mutate({ gameId: game.id, wager })}
                />
              );
            })}
          </div>

          <PlayerProps
            props={data.props ?? []}
            myPicks={data.myPropPicks ?? []}
            games={[...data.games, ...data.availableForUpset]}
            fallbackLockTime={data.propLockTime}
            weekClosed={data.week.status !== "open"}
            now={now}
            pendingPropId={propMutation.isPending ? propMutation.variables?.propId ?? null : null}
            onPick={(propId, selection) => propMutation.mutate({ propId, selection })}
          />

          {upsetEnabled && (
            <UpsetPickPanel
              availableGames={data.availableForUpset}
              myUpsetPick={data.myUpsetPick}
              locked={weekLocked}
              now={now}
              submitting={upsetMutation.isPending}
              onSubmit={(gameId) => upsetMutation.mutate(gameId)}
            />
          )}
        </>
      )}
    </div>
  );
}

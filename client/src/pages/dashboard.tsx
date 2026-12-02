import { useEffect, useMemo, useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { cn } from "@/lib/utils";
import { GameCard } from "@/components/GameCard";
import { UpsetPickPanel } from "@/components/UpsetPickPanel";
import { PlayerProps } from "@/components/PlayerProps";
import { CountdownTimer } from "@/components/CountdownTimer";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useNow } from "@/hooks/use-now";
import { useLiveScores } from "@/hooks/use-live-scores";
import { setUnsavedChanges } from "@/lib/app-refresh";
import { tallyWeek } from "@/lib/projection";
import { WeekSummary, type SeasonStanding } from "@/components/WeekSummary";
import { WeekRecap } from "@/components/WeekRecap";
import { useConsensus, useTeamInfo } from "@/hooks/use-team-info";
import { InstallAppBanner } from "@/components/InstallAppCard";
import { useAuth } from "@/lib/auth";
import { formatEastern } from "@/lib/time";
import { Save } from "lucide-react";
import type { Game, Pick, Prop, PropPick, PropSelection, UpsetPick, Week } from "@shared/schema";

interface DashboardResponse {
  week: Week;
  games: Game[];
  availableForUpset: Game[];
  myPicks: Pick[];
  myUpsetPick: UpsetPick | null;
  props: Prop[];
  myPropPicks: PropPick[];
  propLockTime: string; // when every prop in the week locks (ISO)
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
  // timer so a member can't stage a pick the server will reject.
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

  // Selecting a team only updates this local map — nothing hits the network
  // until the member presses "Save picks". Keyed by gameId so switching back
  // and forth is free, and only the final choice for each game gets sent.
  const [localPicks, setLocalPicks] = useState<Map<number, string>>(new Map());

  useEffect(() => {
    setLocalPicks(new Map());
  }, [activeWeekId]);

  const batchSaveMutation = useMutation({
    mutationFn: async (picks: { gameId: number; selectedTeam: string }[]) => {
      const res = await apiRequest("POST", `/api/weeks/${activeWeekId}/picks/batch`, { picks });
      return (await res.json()) as {
        saved: { gameId: number; selectedTeam: string }[];
        skipped: { gameId: number; message: string }[];
      };
    },
    // Optimistic update: patch the dashboard cache immediately with the
    // picks the user just submitted, so the UI reflects them without
    // waiting for the network roundtrip. If the request fails, roll back
    // to the snapshot taken before the mutation.
    onMutate: async (picks) => {
      const dashKey = [`/api/weeks/${activeWeekId}/dashboard`];
      // Cancel any in-flight refetch so it can't overwrite our optimistic patch.
      await queryClient.cancelQueries({ queryKey: dashKey });
      const previous = queryClient.getQueryData<DashboardResponse>(dashKey);
      if (previous) {
        const nowIso = new Date().toISOString();
        const nextMyPicks = [...previous.myPicks];
        for (const p of picks) {
          const idx = nextMyPicks.findIndex((x) => x.gameId === p.gameId);
          if (idx >= 0) {
            nextMyPicks[idx] = { ...nextMyPicks[idx], selectedTeam: p.selectedTeam, submittedAt: nowIso };
          } else {
            // Insert a placeholder Pick. id/isCorrect/pointsEarned are unknown
            // until the server responds — the invalidateQueries in
            // onSettled below will reconcile with the real row.
            nextMyPicks.push({
              id: -Date.now() - p.gameId, // temporary negative id, replaced on refetch
              gameId: p.gameId,
              userId: previous.myPicks[0]?.userId ?? 0,
              selectedTeam: p.selectedTeam,
              isCorrect: null,
              pointsEarned: null,
              isLock: false,
              submittedAt: nowIso,
            });
          }
        }
        queryClient.setQueryData<DashboardResponse>(dashKey, {
          ...previous,
          myPicks: nextMyPicks,
        });
      }
      // Clear the staging map optimistically too so the "Save picks" button
      // returns to its idle state immediately.
      const stagedSnapshot = new Map(localPicks);
      setLocalPicks((prev) => {
        const next = new Map(prev);
        picks.forEach((p) => next.delete(p.gameId));
        return next;
      });
      return { previous, stagedSnapshot };
    },
    onSuccess: (result, _variables, ctx) => {
      // Any picks the server rejected need to be re-staged so the user can
      // fix and retry. Everything else stays as we already optimistically
      // applied it.
      if (result.skipped.length > 0) {
        setLocalPicks((prev) => {
          const next = new Map(prev);
          result.skipped.forEach((s) => {
            const staged = ctx?.stagedSnapshot?.get(s.gameId);
            if (staged) next.set(s.gameId, staged);
          });
          return next;
        });
        const detail = result.skipped
          .map((s) => {
            const game = data?.games.find((g) => g.id === s.gameId);
            return `${game ? `${game.awayTeam} @ ${game.homeTeam}` : `Game ${s.gameId}`}: ${s.message}`;
          })
          .join("; ");
        toast({
          title: `Saved ${result.saved.length}, ${result.skipped.length} couldn't save`,
          description: detail,
          variant: "destructive",
        });
      } else if (result.saved.length > 0) {
        toast({ title: `Saved ${result.saved.length} pick${result.saved.length === 1 ? "" : "s"}` });
      }
    },
    // A network drop can happen after the server already wrote the picks
    // but before the response reaches this device (this is exactly what
    // happened to a member on a flaky mobile connection — 12 of 15 picks
    // saved server-side, yet the client only saw a failed fetch and kept
    // showing all 15 as unsaved). Rather than trust the failure blindly,
    // re-fetch server truth and reconcile before deciding what to tell them.
    // If that reconciliation check itself fails (e.g. fully offline), fall
    // back to rolling back to the pre-mutation snapshot captured in onMutate.
    onError: async (err, variables, ctx) => {
      try {
        // staleTime: 0 forces a real network request. Without it fetchQuery
        // hands back the optimistic patch from onMutate (it counts as fresh
        // data), so a failed save looked like it had gone through.
        const fresh = await queryClient.fetchQuery<DashboardResponse>({
          queryKey: [`/api/weeks/${activeWeekId}/dashboard`],
          staleTime: 0,
        });
        const freshByGame = new Map(fresh.myPicks.map((p) => [p.gameId, p.selectedTeam]));
        const actuallySaved = variables.filter((v) => freshByGame.get(v.gameId) === v.selectedTeam);
        const stillUnsaved = variables.filter((v) => freshByGame.get(v.gameId) !== v.selectedTeam);

        // Server truth replaces the optimistic patch outright — it already
        // reflects exactly what did and didn't land.
        queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], fresh);

        if (stillUnsaved.length > 0) {
          // onMutate already cleared these from the staging map optimistically;
          // restore only the ones that didn't actually save so the user can
          // retry them, using their original staged selection when available.
          setLocalPicks((prev) => {
            const next = new Map(prev);
            stillUnsaved.forEach((s) => {
              next.set(s.gameId, ctx?.stagedSnapshot?.get(s.gameId) ?? s.selectedTeam);
            });
            return next;
          });
        }

        if (stillUnsaved.length === 0) {
          toast({
            title: `Saved ${actuallySaved.length} pick${actuallySaved.length === 1 ? "" : "s"}`,
            description: "Your connection dropped right after saving, but we double-checked — everything made it through.",
          });
        } else if (actuallySaved.length > 0) {
          toast({
            title: `Saved ${actuallySaved.length}, ${stillUnsaved.length} still need saving`,
            description: "Your connection was unstable partway through. Those picks saved before it dropped — press Save picks again for the rest.",
            variant: "destructive",
          });
        } else {
          toast({
            title: "Couldn't save picks",
            description: "We checked and nothing went through. Check your connection and try again.",
            variant: "destructive",
          });
        }
      } catch {
        // The reconciliation check itself failed (e.g. fully offline) — roll
        // back both the dashboard cache and the staging map to exactly what
        // the user had before the failed submit, rather than guessing.
        if (ctx?.previous) {
          queryClient.setQueryData([`/api/weeks/${activeWeekId}/dashboard`], ctx.previous);
        }
        if (ctx?.stagedSnapshot) {
          setLocalPicks(ctx.stagedSnapshot);
        }
        toast({
          title: "Couldn't save picks",
          description: err instanceof Error ? err.message : "Check your connection and try again.",
          variant: "destructive",
        });
      }
    },
    // Always reconcile with the server — replaces our optimistic placeholders
    // (including any temporary negative ids) with the real rows.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: [`/api/weeks/${activeWeekId}/dashboard`] });
    },
  });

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
    // Same reconciliation as the picks batch save: check whether the write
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

  // A game that has kicked off can't be saved any more, so a selection
  // staged on it no longer counts as unsaved; its saved pick (if any) stands.
  const unsavedGameIds = useMemo(
    () =>
      Array.from(localPicks.entries())
        .filter(([gameId, team]) => picksByGame.get(gameId)?.selectedTeam !== team)
        .filter(([gameId]) => {
          const game = data?.games.find((g) => g.id === gameId);
          return !!game && now < new Date(game.kickoff).getTime();
        })
        .map(([gameId]) => gameId),
    [localPicks, picksByGame, data, now],
  );
  const unsavedCount = unsavedGameIds.length;

  // Tell the return-to-app reload not to discard unsaved picks.
  useEffect(() => {
    setUnsavedChanges(unsavedCount > 0);
    return () => setUnsavedChanges(false);
  }, [unsavedCount]);

  useEffect(() => {
    if (unsavedCount === 0) return;
    const handler = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [unsavedCount]);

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

  const handleWeekChange = (weekId: number) => {
    if (unsavedCount > 0 && !window.confirm("You have unsaved picks for this week. Switch weeks and discard them?")) {
      return;
    }
    setSelectedWeekId(weekId);
  };

  const handleSavePicks = () => {
    const picks = unsavedGameIds.map((gameId) => ({ gameId, selectedTeam: localPicks.get(gameId)! }));
    if (picks.length > 0) batchSaveMutation.mutate(picks);
  };

  if (!weeks.length) {
    return (
      <div className="rounded-lg border border-dashed border-border p-8 text-center text-muted-foreground">
        No weeks have been set up yet. Check back once your commissioner opens the week.
      </div>
    );
  }

  return (
    <div className={cn("flex flex-col gap-6", unsavedCount > 0 && "pb-20")}>
      <InstallAppBanner />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight" data-testid="text-week-label">
            {data?.week.label ?? "This Week"}
          </h1>
          {data && (
            <p className="text-sm text-muted-foreground">
              {submittedCount}/{totalGames} picks saved
              {unsavedCount > 0 && <span className="font-medium text-accent"> · {unsavedCount} unsaved</span>}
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
            <Select value={String(activeWeekId ?? "")} onValueChange={(v) => handleWeekChange(Number(v))}>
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
              const savedTeam = picksByGame.get(game.id)?.selectedTeam ?? null;
              const selectedTeam = kickedOff ? savedTeam : localPicks.get(game.id) ?? savedTeam;
              return (
                <GameCard
                  key={game.id}
                  game={game}
                  pick={picksByGame.get(game.id)}
                  selectedTeam={selectedTeam}
                  unsaved={unsavedGameIds.includes(game.id)}
                  locked={weekLocked || kickedOff}
                  kickedOff={kickedOff && !weekLocked}
                  live={liveScores[game.id]}
                  teamInfo={teamInfo}
                  split={split[game.id]}
                  onSelect={(team) => setLocalPicks((prev) => new Map(prev).set(game.id, team))}
                  lockEnabled={lockEnabled}
                  canToggleLock={
                    lockEnabled &&
                    !weekLocked &&
                    !kickedOff &&
                    !lockFrozen &&
                    !!picksByGame.get(game.id) &&
                    !unsavedGameIds.includes(game.id)
                  }
                  lockPending={lockMutation.isPending}
                  onToggleLock={() => lockMutation.mutate(picksByGame.get(game.id)?.isLock ? null : game.id)}
                />
              );
            })}
          </div>

          {unsavedCount > 0 && (
            <div
              className="fixed inset-x-4 bottom-[calc(4.5rem+env(safe-area-inset-bottom))] z-50 flex items-center justify-between gap-3 rounded-lg border border-card-border bg-card p-3 shadow-lg sm:inset-x-auto sm:bottom-4 sm:right-6 sm:w-96"
              data-testid="bar-save-picks"
            >
              <span className="text-sm font-medium">
                {unsavedCount} pick{unsavedCount === 1 ? "" : "s"} not saved yet
              </span>
              <Button
                onClick={handleSavePicks}
                disabled={batchSaveMutation.isPending}
                data-testid="button-save-picks"
              >
                <Save className="h-4 w-4" />
                {batchSaveMutation.isPending ? "Saving..." : "Save picks"}
              </Button>
            </div>
          )}

          <PlayerProps
            props={data.props ?? []}
            myPicks={data.myPropPicks ?? []}
            games={[...data.games, ...data.availableForUpset]}
            lockTime={data.propLockTime}
            locked={data.week.status !== "open" || now >= new Date(data.propLockTime).getTime()}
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

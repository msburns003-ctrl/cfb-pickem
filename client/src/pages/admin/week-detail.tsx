import { useState } from "react";
import { useParams, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { useNow } from "@/hooks/use-now";
import { useLiveScores } from "@/hooks/use-live-scores";
import { ArrowLeft, Plus, Trash2, Trophy, DollarSign, RefreshCw, Download, CloudDownload } from "lucide-react";
import { cn } from "@/lib/utils";
import { ShareUpdateCard } from "@/components/ShareUpdateCard";
import { AdminProps, type AdminProp } from "@/components/AdminProps";
import { formatEastern, isoToEasternInputValue, easternInputValueToIso } from "@/lib/time";
import type { GridResponse } from "@/lib/grid-pdf";
import type { Game, Week } from "@shared/schema";

interface AdminWeekResponse {
  week: Week;
  games: Game[];
  pickProgress: { userId: number; name: string; picksSubmitted: number; hasUpsetPick: boolean }[];
  ATS_THRESHOLD: number;
  weeklyWinners: { userId: number; name: string; points: number }[];
  props: AdminProp[];
  propLockTime: string; // effective cap: the override if set (never past the pick deadline), else the pick deadline
  autoGrade: {
    enabled: boolean;
    status: { lastRunAt: string; savedScores: number; graded: boolean; error: string | null } | null;
  };
}

const emptyGameForm = { awayTeam: "", homeTeam: "", favoriteTeam: "", spread: "", kickoff: "", broadcast: "" };

function teamLabel(team: string, rank: number | null) {
  return rank ? `#${rank} ${team}` : team;
}

type SubmissionStatus = "none" | "partial" | "complete" | "empty";

function submissionStatus(submitted: number, total: number): SubmissionStatus {
  if (total === 0) return "empty";
  if (submitted === 0) return "none";
  if (submitted < total) return "partial";
  return "complete";
}

const submissionRowStyles: Record<SubmissionStatus, string> = {
  empty: "border-card-border",
  none: "border-red-500/40 bg-red-500/10",
  partial: "border-yellow-500/40 bg-yellow-500/10",
  complete: "border-green-500/40 bg-green-500/10",
};

const submissionTextStyles: Record<SubmissionStatus, string> = {
  empty: "text-muted-foreground",
  none: "text-red-700 dark:text-red-400",
  partial: "text-yellow-700 dark:text-yellow-400",
  complete: "text-green-700 dark:text-green-400",
};

const submissionDotStyles: Record<SubmissionStatus, string> = {
  empty: "bg-muted-foreground/40",
  none: "bg-red-500",
  partial: "bg-yellow-500",
  complete: "bg-green-500",
};

const submissionLegend: { status: SubmissionStatus; label: string }[] = [
  { status: "complete", label: "All picks in" },
  { status: "partial", label: "Partial" },
  { status: "none", label: "Nothing yet" },
];

export default function AdminWeekDetailPage() {
  const params = useParams<{ id: string }>();
  const weekId = Number(params.id);
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [addOpen, setAddOpen] = useState(false);
  const [gameForm, setGameForm] = useState(emptyGameForm);
  const [scoreDrafts, setScoreDrafts] = useState<Record<number, { away: string; home: string }>>({});
  const [payoutDraft, setPayoutDraft] = useState<string | null>(null);

  const { data, isLoading } = useQuery<AdminWeekResponse>({ queryKey: [`/api/admin/weeks/${weekId}`] });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: [`/api/admin/weeks/${weekId}`] });

  const updateWeekMutation = useMutation({
    mutationFn: (fields: Partial<Week>) => apiRequest("PATCH", `/api/admin/weeks/${weekId}`, fields),
    onSuccess: () => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/weeks"] });
      queryClient.invalidateQueries({ queryKey: ["/api/playoff/standings"] });
    },
    onError: (err) =>
      toast({ title: "Couldn't update the week", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const addGameMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/weeks/${weekId}/games/import`, {
        games: [
          {
            ...gameForm,
            spread: Number(gameForm.spread),
            kickoff: easternInputValueToIso(gameForm.kickoff),
            broadcast: gameForm.broadcast || null,
          },
        ],
      });
      return res.json();
    },
    onSuccess: () => {
      invalidate();
      setGameForm(emptyGameForm);
      setAddOpen(false);
      toast({ title: "Game added" });
    },
    onError: (err) => toast({ title: "Couldn't add game", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const toggleSelectedMutation = useMutation({
    mutationFn: ({ id, isSelected }: { id: number; isSelected: boolean }) => apiRequest("PATCH", `/api/admin/games/${id}`, { isSelected }),
    onSuccess: invalidate,
  });

  // Per-game point value (blank = default), SU/ATS and wager mode.
  const updateGameMutation = useMutation({
    mutationFn: ({ id, ...fields }: { id: number; pointValue?: number | null; pickType?: "SU" | "ATS"; isWagerGame?: boolean }) =>
      apiRequest("PATCH", `/api/admin/games/${id}`, fields),
    onSuccess: invalidate,
    onError: (err) => toast({ title: "Couldn't update the game", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const deleteGameMutation = useMutation({
    mutationFn: (id: number) => apiRequest("DELETE", `/api/admin/games/${id}`),
    onSuccess: invalidate,
  });

  const resultMutation = useMutation({
    mutationFn: ({ id, awayScore, homeScore }: { id: number; awayScore: number; homeScore: number }) =>
      apiRequest("POST", `/api/admin/games/${id}/result`, { awayScore, homeScore }),
    onSuccess: invalidate,
    onError: (err) => toast({ title: "Couldn't save score", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const gradeMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/weeks/${weekId}/grade`);
      return (await res.json()) as { ok: true; gradedGameIds: number[]; pendingGameIds: number[]; weekFullyGraded: boolean };
    },
    onSuccess: (result) => {
      invalidate();
      queryClient.invalidateQueries({ queryKey: ["/api/standings"] });
      queryClient.invalidateQueries({ queryKey: ["/api/playoff/standings"] });
      const gradedCount = result.gradedGameIds.length;
      const pendingCount = result.pendingGameIds.length;
      toast({
        title: result.weekFullyGraded ? "Week fully graded" : `Graded ${gradedCount} game${gradedCount === 1 ? "" : "s"}`,
        description: result.weekFullyGraded
          ? "All selected games are final. Standings have been updated."
          : `${pendingCount} game${pendingCount === 1 ? "" : "s"} still in progress — grade again once they finish.`,
      });
    },
    onError: (err) => toast({ title: "Couldn't grade games", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const downloadGridMutation = useMutation({
    mutationFn: async () => {
      const [res, { downloadGridPdf }] = await Promise.all([
        apiRequest("GET", `/api/weeks/${weekId}/grid`),
        import("@/lib/grid-pdf"),
      ]);
      const gridData = (await res.json()) as GridResponse;
      downloadGridPdf(gridData);
    },
    onError: (err) =>
      toast({
        title: "Couldn't generate PDF",
        description: err instanceof Error ? err.message : "The grid isn't available yet.",
        variant: "destructive",
      }),
  });

  const [noLineGames, setNoLineGames] = useState<{ awayTeam: string; homeTeam: string; kickoff: string }[]>([]);
  const importEspnMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/weeks/${weekId}/games/import-espn`);
      return (await res.json()) as {
        added: number;
        refreshed: number;
        lockedByPicks: number;
        noLine: { awayTeam: string; homeTeam: string; kickoff: string }[];
        totalFromEspn: number;
      };
    },
    onSuccess: (result) => {
      invalidate();
      setNoLineGames(result.noLine);
      const parts: string[] = [];
      if (result.added) parts.push(`${result.added} added`);
      if (result.refreshed) parts.push(`${result.refreshed} line${result.refreshed === 1 ? "" : "s"} updated`);
      if (result.lockedByPicks) parts.push(`${result.lockedByPicks} kept as-is (already picked)`);
      if (result.noLine.length) parts.push(`${result.noLine.length} without a line yet`);
      toast({
        title: result.totalFromEspn === 0 ? "ESPN has no games for this week" : "Games imported from ESPN",
        description: parts.length ? parts.join(" · ") : result.totalFromEspn > 0 ? "Everything is already up to date." : "Check the pick deadline is in the right week.",
      });
    },
    onError: (err) => toast({ title: "Couldn't import games", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const checkGamesMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", `/api/admin/weeks/${weekId}/check-games`);
      return (await res.json()) as { updated: Game[]; stillScheduled: Game[]; unmatched: Game[] };
    },
    onSuccess: (result) => {
      invalidate();
      const parts: string[] = [];
      if (result.updated.length) parts.push(`${result.updated.length} game${result.updated.length === 1 ? "" : "s"} marked final`);
      if (result.stillScheduled.length) parts.push(`${result.stillScheduled.length} still in progress`);
      if (result.unmatched.length) parts.push(`${result.unmatched.length} not found yet — enter manually if needed`);
      toast({
        title: parts.length ? "Games checked" : "Nothing to update",
        description: parts.length ? parts.join(" · ") : "No games have finished yet.",
      });
    },
    onError: (err) => toast({ title: "Couldn't check games", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const now = useNow();
  const liveScores = useLiveScores(weekId, data?.games.filter((g) => g.isSelected) ?? [], now);

  if (isLoading || !data) return <p className="text-muted-foreground">Loading...</p>;

  const { week, games, pickProgress, weeklyWinners, autoGrade } = data;
  const isGridLocked = week.status !== "open" || Date.now() >= new Date(week.pickDeadline).getTime();
  const payoutAmountValue = payoutDraft ?? (week.payoutAmount != null ? String(week.payoutAmount) : "");
  const selectedGames = games.filter((g) => g.isSelected);
  const candidateGames = games.filter((g) => !g.isSelected);
  const finalSelectedGames = selectedGames.filter((g) => g.status === "final");
  const allSelectedFinal = selectedGames.length > 0 && selectedGames.every((g) => g.status === "final");
  const anySelectedFinal = finalSelectedGames.length > 0;
  // Selected games ESPN reports as final that haven't been saved here yet.
  const espnFinalCount = selectedGames.filter((g) => g.status !== "final" && liveScores[g.id]?.state === "post").length;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Link href="/admin" data-testid="link-back-weeks">
              <Button variant="ghost" size="icon">
                <ArrowLeft className="h-4 w-4" />
              </Button>
            </Link>
            <h2 className="font-display text-lg font-semibold">{week.label}</h2>
            <Badge>{week.status}</Badge>
          </div>
          <Button
            size="sm"
            variant="outline"
            onClick={() => downloadGridMutation.mutate()}
            disabled={!isGridLocked || downloadGridMutation.isPending}
            data-testid="button-download-grid-pdf"
          >
            <Download className="h-4 w-4" />
            {downloadGridMutation.isPending ? "Preparing PDF..." : "Download Grid PDF"}
          </Button>
        </div>
        {!isGridLocked && (
          <p className="text-xs text-muted-foreground">The grid unlocks once picks are locked for this week.</p>
        )}
      </div>

      <AdminProps
        weekId={weekId}
        props={data.props ?? []}
        games={data.games}
        onChanged={() => {
          invalidate();
          queryClient.invalidateQueries({ queryKey: [`/api/weeks/${weekId}/dashboard`] });
        }}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Week settings</CardTitle>
        </CardHeader>
        <CardContent className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label>Pick deadline (Eastern Time)</Label>
            <Input
              type="datetime-local"
              defaultValue={isoToEasternInputValue(week.pickDeadline)}
              onBlur={(e) => e.target.value && updateWeekMutation.mutate({ pickDeadline: easternInputValueToIso(e.target.value) })}
              data-testid="input-edit-deadline"
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Props lock cap (Eastern Time)</Label>
            <div className="flex gap-2">
              <Input
                type="datetime-local"
                key={week.propLockTime ?? "default"}
                defaultValue={isoToEasternInputValue(week.propLockTime ?? data.propLockTime)}
                onBlur={(e) =>
                  e.target.value &&
                  e.target.value !== isoToEasternInputValue(week.propLockTime ?? data.propLockTime) &&
                  updateWeekMutation.mutate({ propLockTime: easternInputValueToIso(e.target.value) })
                }
                data-testid="input-edit-prop-lock"
              />
              {week.propLockTime && (
                <Button type="button" variant="outline" onClick={() => updateWeekMutation.mutate({ propLockTime: null })} data-testid="button-reset-prop-lock">
                  Reset
                </Button>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {week.propLockTime ? "Set by you." : "Defaults to the pick deadline."} Each prop locks at its own game's kickoff, never later than this time or the pick deadline.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Money games per week</Label>
            <Input
              type="number"
              min={0}
              defaultValue={week.moneyGameCount}
              onBlur={(e) => updateWeekMutation.mutate({ moneyGameCount: Number(e.target.value) })}
              disabled={week.lockOfWeekEnabled === true}
              data-testid="input-edit-money-count"
            />
            {week.lockOfWeekEnabled === true && (
              <p className="text-xs text-muted-foreground">Lock of the Week weeks have no money games.</p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Switch
                checked={week.upsetPickEnabled !== false}
                onCheckedChange={(checked) => updateWeekMutation.mutate({ upsetPickEnabled: checked })}
                data-testid="switch-upset-pick-enabled"
              />
              <Label>Bonus underdog pick</Label>
            </div>
            <p className="text-xs text-muted-foreground">Off hides the underdog pick for members this week.</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Switch
                checked={week.lockOfWeekEnabled === true}
                onCheckedChange={(checked) => updateWeekMutation.mutate({ lockOfWeekEnabled: checked })}
                data-testid="switch-lock-of-week-enabled"
              />
              <Label>Lock of the Week</Label>
            </div>
            <p className="text-xs text-muted-foreground">
              Each member locks one pick: double points if right, minus the base if wrong. Turns money games off. Can't be changed once picks are graded.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <div className="flex items-center gap-2">
              <Switch
                checked={week.isPlayoff === true}
                onCheckedChange={(checked) => updateWeekMutation.mutate({ isPlayoff: checked })}
                data-testid="switch-playoff-week"
              />
              <Label>College Football Playoff week</Label>
            </div>
            <p className="text-xs text-muted-foreground">
              Graded game picks from this week count in the playoff side pot, and still count in the season standings. Set each game's points: round 1 is 2, quarterfinals 3, semifinals 4, the national title 5.
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label>Status</Label>
            <Select value={week.status} onValueChange={(v) => updateWeekMutation.mutate({ status: v as Week["status"] })}>
              <SelectTrigger data-testid="select-week-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="setup">Setup (hidden from members)</SelectItem>
                <SelectItem value="open">Open (accepting picks)</SelectItem>
                <SelectItem value="locked">Locked (no more picks)</SelectItem>
                <SelectItem value="graded">Graded</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col justify-end">
            <Button
              onClick={() => gradeMutation.mutate()}
              disabled={!anySelectedFinal || gradeMutation.isPending}
              data-testid="button-grade-week"
            >
              <Trophy className="h-4 w-4" /> Grade Completed Games
            </Button>
            {selectedGames.length > 0 && (
              <p className="mt-1 text-xs text-muted-foreground">
                {allSelectedFinal
                  ? "All games final — this will finish grading the week."
                  : anySelectedFinal
                    ? `${finalSelectedGames.length}/${selectedGames.length} games final — grading now only scores those.`
                    : "Enter a final score for at least one selected game first."}
              </p>
            )}
          </div>
        </CardContent>
      </Card>

      {weeklyWinners.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <DollarSign className="h-4 w-4 text-accent" /> Weekly Payout
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3">
            <p className="text-sm">
              {weeklyWinners.length === 1 ? "Winner: " : "Winners (tied): "}
              <span className="font-medium">{weeklyWinners.map((w) => w.name).join(", ")}</span>
              <span className="text-muted-foreground"> · {weeklyWinners[0].points} pts</span>
            </p>
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1.5">
                <Label>Amount ($)</Label>
                <Input
                  type="number"
                  step="0.01"
                  min={0}
                  className="w-32"
                  value={payoutAmountValue}
                  onChange={(e) => setPayoutDraft(e.target.value)}
                  onBlur={(e) => {
                    const amount = e.target.value === "" ? null : Number(e.target.value);
                    updateWeekMutation.mutate({ payoutAmount: amount });
                    setPayoutDraft(null);
                  }}
                  data-testid="input-payout-amount"
                />
              </div>
              <div className="flex items-center gap-1.5">
                <Switch
                  checked={week.payoutPaid}
                  onCheckedChange={(checked) => updateWeekMutation.mutate({ payoutPaid: checked })}
                  data-testid="switch-payout-paid"
                />
                <span className="text-sm text-muted-foreground">{week.payoutPaid ? "Paid" : "Unpaid"}</span>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader className="flex flex-row items-center justify-between">
          <CardTitle className="text-base">Games ({selectedGames.length} selected · {candidateGames.length} candidates)</CardTitle>
          <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => importEspnMutation.mutate()}
            disabled={importEspnMutation.isPending}
            title="Add this week's FBS games and betting lines from ESPN. Lines on games nobody has picked yet are refreshed."
            data-testid="button-import-espn"
          >
            <CloudDownload className="h-4 w-4" />
            {importEspnMutation.isPending ? "Importing..." : "Import from ESPN"}
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => checkGamesMutation.mutate()}
            disabled={checkGamesMutation.isPending || games.every((g) => g.status === "final")}
            data-testid="button-check-games"
          >
            <RefreshCw className={cn("h-4 w-4", checkGamesMutation.isPending && "animate-spin")} />
            {checkGamesMutation.isPending ? "Checking..." : "Check Games"}
          </Button>
          <Dialog open={addOpen} onOpenChange={setAddOpen}>
            <DialogTrigger asChild>
              <Button size="sm" variant="outline" data-testid="button-add-game">
                <Plus className="h-4 w-4" /> Add Game
              </Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Add a game</DialogTitle>
              </DialogHeader>
              <div className="grid grid-cols-2 gap-3">
                <div className="flex flex-col gap-1.5 col-span-1">
                  <Label>Away team</Label>
                  <Input value={gameForm.awayTeam} onChange={(e) => setGameForm((f) => ({ ...f, awayTeam: e.target.value }))} data-testid="input-away-team" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Home team</Label>
                  <Input value={gameForm.homeTeam} onChange={(e) => setGameForm((f) => ({ ...f, homeTeam: e.target.value }))} data-testid="input-home-team" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Favorite</Label>
                  <Input value={gameForm.favoriteTeam} onChange={(e) => setGameForm((f) => ({ ...f, favoriteTeam: e.target.value }))} data-testid="input-favorite-team" />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label>Spread</Label>
                  <Input type="number" step="0.5" value={gameForm.spread} onChange={(e) => setGameForm((f) => ({ ...f, spread: e.target.value }))} data-testid="input-spread" />
                </div>
                <div className="flex flex-col gap-1.5 col-span-2">
                  <Label>Kickoff (Eastern Time)</Label>
                  <Input type="datetime-local" value={gameForm.kickoff} onChange={(e) => setGameForm((f) => ({ ...f, kickoff: e.target.value }))} data-testid="input-kickoff" />
                </div>
                <div className="flex flex-col gap-1.5 col-span-2">
                  <Label>Broadcast (optional)</Label>
                  <Input value={gameForm.broadcast} onChange={(e) => setGameForm((f) => ({ ...f, broadcast: e.target.value }))} data-testid="input-broadcast" />
                </div>
              </div>
              <DialogFooter>
                <Button
                  onClick={() => addGameMutation.mutate()}
                  disabled={!gameForm.awayTeam || !gameForm.homeTeam || !gameForm.favoriteTeam || !gameForm.spread || !gameForm.kickoff || addGameMutation.isPending}
                  data-testid="button-save-game"
                >
                  Add Game
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          </div>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          <p className="text-xs text-muted-foreground" data-testid="text-auto-grade-status">
            {autoGrade.enabled ? (
              <>
                Automatic scoring is on: final scores are saved from ESPN and graded every 5 minutes once picks lock. When the latest week is fully graded, the next week is created in Setup with ESPN's games.
                {autoGrade.status &&
                  (autoGrade.status.error
                    ? ` Last run ${formatEastern(autoGrade.status.lastRunAt, { hour: "numeric", minute: "2-digit" })} failed: ${autoGrade.status.error}. Use the buttons to score manually.`
                    : ` Last run ${formatEastern(autoGrade.status.lastRunAt, { hour: "numeric", minute: "2-digit" })}: saved ${autoGrade.status.savedScores} score${autoGrade.status.savedScores === 1 ? "" : "s"}${autoGrade.status.graded ? ", graded" : ""}.`)}
              </>
            ) : (
              "Automatic scoring is off. Use Check Games and Grade to score this week."
            )}
          </p>
          {noLineGames.length > 0 && (
            <div className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="text-no-line-games">
              <p className="font-medium">No betting line on ESPN yet, so not added:</p>
              <p className="mt-1 text-muted-foreground">
                {noLineGames
                  .map((g) => `${g.awayTeam} @ ${g.homeTeam} (${formatEastern(g.kickoff, { weekday: "short", hour: "numeric", minute: "2-digit" })})`)
                  .join(" · ")}
              </p>
              <p className="mt-1 text-xs text-muted-foreground">Import again later to pick up new lines, or use Add Game to enter one.</p>
            </div>
          )}
          {espnFinalCount > 0 && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm" data-testid="text-espn-final-hint">
              ESPN shows {espnFinalCount} selected game{espnFinalCount === 1 ? "" : "s"} as final.{" "}
              {autoGrade.enabled ? (
                "They'll be saved and graded automatically within 5 minutes."
              ) : (
                <>
                  Click <span className="font-medium">Check Games</span> to save the score{espnFinalCount === 1 ? "" : "s"}, then grade.
                </>
              )}
            </p>
          )}
          {games.length === 0 && <p className="text-sm text-muted-foreground">No games yet. Add candidates to build this week's slate.</p>}
          {games.map((game) => {
            const draft = scoreDrafts[game.id] ?? { away: game.awayScore?.toString() ?? "", home: game.homeScore?.toString() ?? "" };
            return (
              <div key={game.id} className={cn("rounded-lg border p-3", game.isSelected ? "border-primary/30 bg-primary/5" : "border-card-border bg-card")} data-testid={`row-admin-game-${game.id}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-sm font-medium">
                      {teamLabel(game.awayTeam, game.awayRank)} @ {teamLabel(game.homeTeam, game.homeRank)}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {game.favoriteTeam} -{game.spread} · {game.pickType} ·{" "}
                      {formatEastern(game.kickoff, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                      {game.broadcast ? ` · ${game.broadcast}` : ""}
                    </p>
                  </div>
                  <div className="flex w-full flex-wrap items-center gap-3 sm:w-auto sm:justify-end">
                    <div className="flex items-center gap-1.5">
                      <Input
                        className="h-8 w-16"
                        type="number"
                        min={1}
                        max={10}
                        placeholder="Pts"
                        key={`pv-${game.id}-${game.pointValue ?? "default"}`}
                        defaultValue={game.pointValue ?? ""}
                        onBlur={(e) => {
                          const v = e.target.value === "" ? null : Number(e.target.value);
                          if (v !== (game.pointValue ?? null)) updateGameMutation.mutate({ id: game.id, pointValue: v });
                        }}
                        disabled={game.isWagerGame === true}
                        title={game.isWagerGame === true ? "Not used on a wager game: each member's wager is the stake." : "Points for a correct pick (1-10). Blank = default (2 for a money game, else 1)."}
                        aria-label="Point value"
                        data-testid={`input-point-value-${game.id}`}
                      />
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        className="h-8 w-14"
                        onClick={() => updateGameMutation.mutate({ id: game.id, pickType: game.pickType === "ATS" ? "SU" : "ATS" })}
                        disabled={game.isWagerGame === true}
                        title="Toggle against the spread / straight up"
                        data-testid={`button-pick-type-${game.id}`}
                      >
                        {game.pickType}
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={game.isWagerGame === true ? "default" : "outline"}
                        className="h-8"
                        aria-pressed={game.isWagerGame === true}
                        onClick={() => updateGameMutation.mutate({ id: game.id, isWagerGame: game.isWagerGame !== true })}
                        title="Wager game: members risk 1-5 points on their pick (+ the wager if right, - the wager if wrong). Always against the spread."
                        data-testid={`button-wager-game-${game.id}`}
                      >
                        Wager
                      </Button>
                    </div>
                    {game.isSelected && game.isMoneyGame && (
                      <Badge className="gap-1 bg-accent text-accent-foreground" data-testid={`badge-admin-money-${game.id}`}>
                        <DollarSign className="h-3 w-3" /> Money game
                      </Badge>
                    )}
                    {game.status === "final" ? (
                      <Badge variant="outline">
                        Final {game.awayScore}-{game.homeScore}
                      </Badge>
                    ) : (
                      <div className="flex items-center gap-1 flex-wrap">
                        <Input
                          className="h-8 w-20"
                          placeholder="Away"
                          value={draft.away}
                          onChange={(e) => setScoreDrafts((d) => ({ ...d, [game.id]: { ...draft, away: e.target.value } }))}
                          data-testid={`input-away-score-${game.id}`}
                        />
                        <Input
                          className="h-8 w-20"
                          placeholder="Home"
                          value={draft.home}
                          onChange={(e) => setScoreDrafts((d) => ({ ...d, [game.id]: { ...draft, home: e.target.value } }))}
                          data-testid={`input-home-score-${game.id}`}
                        />
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={draft.away === "" || draft.home === ""}
                          onClick={() => resultMutation.mutate({ id: game.id, awayScore: Number(draft.away), homeScore: Number(draft.home) })}
                          data-testid={`button-save-score-${game.id}`}
                        >
                          Save
                        </Button>
                      </div>
                    )}
                    <div className="flex items-center gap-1.5">
                      <Switch
                        checked={game.isSelected}
                        onCheckedChange={(checked) => toggleSelectedMutation.mutate({ id: game.id, isSelected: checked })}
                        data-testid={`switch-selected-${game.id}`}
                      />
                      <span className="text-xs text-muted-foreground">On slate</span>
                    </div>
                    <Button variant="ghost" size="icon" onClick={() => deleteGameMutation.mutate(game.id)} data-testid={`button-delete-game-${game.id}`}>
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </CardContent>
      </Card>

      <ShareUpdateCard week={week} isLocked={isGridLocked} />

      <Card>
        <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-3 space-y-0">
          <CardTitle className="text-base">Pick progress</CardTitle>
          <div className="flex flex-wrap items-center gap-3">
            {submissionLegend.map((item) => (
              <div key={item.status} className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <span className={cn("h-2.5 w-2.5 rounded-full", submissionDotStyles[item.status])} />
                {item.label}
              </div>
            ))}
          </div>
        </CardHeader>
        <CardContent className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {pickProgress.map((p) => {
            const status = submissionStatus(p.picksSubmitted, selectedGames.length);
            return (
              <div
                key={p.userId}
                className={cn("flex items-center justify-between rounded-md border px-3 py-2 text-sm", submissionRowStyles[status])}
                data-testid={`row-progress-${p.userId}`}
              >
                <span>{p.name}</span>
                <span className={cn("text-xs font-medium", submissionTextStyles[status])}>
                  {p.picksSubmitted}/{selectedGames.length}
                  {week.upsetPickEnabled !== false && p.hasUpsetPick ? " +U" : ""}
                </span>
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
}

import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useToast } from "@/hooks/use-toast";
import { Plus, Trash2 } from "lucide-react";
import type { Game, Prop } from "@shared/schema";
import { formatEastern } from "@/lib/time";

export type AdminProp = Prop & { pickCount: number; lockTime?: string };

const emptyForm = { playerName: "", team: "", statLabel: "", line: "", points: "1", gameId: "", source: "" };

// Admin: create and edit a week's player props, and enter the actual stat once
// it is known (that sets over/under/push and grades every pick; entering a
// different number later corrects and regrades).
export function AdminProps({ weekId, props, games, onChanged }: { weekId: number; props: AdminProp[]; games: Game[]; onChanged: () => void }) {
  const { toast } = useToast();
  const [form, setForm] = useState(emptyForm);
  const done = { onSuccess: onChanged };
  const onError = (err: unknown) =>
    toast({ title: "Couldn't update the prop", description: err instanceof Error ? err.message : undefined, variant: "destructive" });

  const createMutation = useMutation({
    mutationFn: () =>
      apiRequest("POST", `/api/admin/weeks/${weekId}/props`, {
        playerName: form.playerName,
        team: form.team || null,
        statLabel: form.statLabel,
        line: Number(form.line),
        points: Number(form.points) || 1,
        gameId: form.gameId ? Number(form.gameId) : null,
        source: form.source || null,
      }),
    onSuccess: () => {
      setForm(emptyForm);
      onChanged();
    },
    onError,
  });
  const patchMutation = useMutation({
    mutationFn: ({ id, fields }: { id: number; fields: Record<string, unknown> }) => apiRequest("PATCH", `/api/admin/props/${id}`, fields),
    ...done,
    onError,
  });
  const deleteMutation = useMutation({ mutationFn: (id: number) => apiRequest("DELETE", `/api/admin/props/${id}`), ...done, onError });
  const resultMutation = useMutation({
    mutationFn: ({ id, actualValue }: { id: number; actualValue: number | null }) => apiRequest("POST", `/api/admin/props/${id}/result`, { actualValue }),
    ...done,
    onSuccess: () => {
      toast({ title: "Prop graded" });
      onChanged();
    },
    onError,
  });

  const canCreate = form.playerName.trim() && form.statLabel.trim() && form.line !== "" && !Number.isNaN(Number(form.line));
  const gameLabel = (id: number | null) => {
    const g = games.find((x) => x.id === id);
    return g ? `${g.awayTeam} @ ${g.homeTeam}` : null;
  };

  return (
    <Card data-testid="card-admin-props">
      <CardHeader>
        <CardTitle className="text-base">Player props</CardTitle>
        <p className="text-sm text-muted-foreground">
          Each prop locks at its game's kickoff, never later than the props lock cap in Week settings (or the pick deadline). A prop with no game locks at the cap. Enter the actual stat after the game to
          grade; a picked prop can't be deleted.
        </p>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {props.length === 0 && <p className="text-sm text-muted-foreground">No props this week.</p>}
        {props.map((p) => (
          <div key={p.id} className="flex flex-col gap-2 rounded-md border border-card-border p-3" data-testid={`row-admin-prop-${p.id}`}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-medium">
                {p.playerName}
                {p.team && <span className="font-normal text-muted-foreground"> ({p.team})</span>} · {p.statLabel}
                {gameLabel(p.gameId) && <span className="font-normal text-muted-foreground"> · {gameLabel(p.gameId)}</span>}
                {p.lockTime && (
                  <span className="font-normal text-muted-foreground" data-testid={`text-admin-prop-lock-${p.id}`}>
                    {" "}
                    · locks {formatEastern(p.lockTime, { weekday: "short", hour: "numeric", minute: "2-digit" })}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <Badge variant="outline">{p.pickCount} pick{p.pickCount === 1 ? "" : "s"}</Badge>
                {p.result !== "pending" && <Badge>{p.result}</Badge>}
                <Button
                  size="icon"
                  variant="ghost"
                  disabled={p.pickCount > 0 || deleteMutation.isPending}
                  title={p.pickCount > 0 ? "Members have picked this prop" : "Delete prop"}
                  onClick={() => window.confirm(`Delete the ${p.playerName} prop?`) && deleteMutation.mutate(p.id)}
                  data-testid={`button-delete-prop-${p.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Line</Label>
                <Input
                  type="number"
                  step="0.5"
                  defaultValue={p.line}
                  onBlur={(e) => e.target.value !== "" && Number(e.target.value) !== p.line && patchMutation.mutate({ id: p.id, fields: { line: Number(e.target.value) } })}
                  data-testid={`input-prop-line-${p.id}`}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Points</Label>
                <Input
                  type="number"
                  min={1}
                  defaultValue={p.points}
                  onBlur={(e) => Number(e.target.value) >= 1 && Number(e.target.value) !== p.points && patchMutation.mutate({ id: p.id, fields: { points: Number(e.target.value) } })}
                  data-testid={`input-prop-points-${p.id}`}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label className="text-xs">Actual {p.statLabel.toLowerCase()}</Label>
                <Input
                  type="number"
                  step="0.5"
                  defaultValue={p.actualValue ?? ""}
                  placeholder="enter when final"
                  onBlur={(e) => {
                    const v = e.target.value === "" ? null : Number(e.target.value);
                    if (v !== p.actualValue) resultMutation.mutate({ id: p.id, actualValue: v });
                  }}
                  data-testid={`input-prop-actual-${p.id}`}
                />
              </div>
            </div>
          </div>
        ))}

        <form
          className="grid gap-2 sm:grid-cols-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (canCreate) createMutation.mutate();
          }}
        >
          <Input placeholder="Player" value={form.playerName} onChange={(e) => setForm({ ...form, playerName: e.target.value })} data-testid="input-new-prop-player" />
          <Input placeholder="Team" value={form.team} onChange={(e) => setForm({ ...form, team: e.target.value })} />
          <Input placeholder="Stat (Passing Yards)" value={form.statLabel} onChange={(e) => setForm({ ...form, statLabel: e.target.value })} data-testid="input-new-prop-stat" />
          <Input type="number" step="0.5" placeholder="Line" value={form.line} onChange={(e) => setForm({ ...form, line: e.target.value })} data-testid="input-new-prop-line" />
          <Input type="number" min={1} placeholder="Points" value={form.points} onChange={(e) => setForm({ ...form, points: e.target.value })} />
          <select
            className="h-9 rounded-md border border-input bg-background px-2 text-sm"
            value={form.gameId}
            onChange={(e) => setForm({ ...form, gameId: e.target.value })}
            aria-label="Game (context only)"
          >
            <option value="">Game (optional)</option>
            {games.filter((g) => g.isSelected).map((g) => (
              <option key={g.id} value={g.id}>
                {g.awayTeam} @ {g.homeTeam}
              </option>
            ))}
          </select>
          <Input className="sm:col-span-2" placeholder="Source (optional)" value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} />
          <Button type="submit" disabled={!canCreate || createMutation.isPending} data-testid="button-add-prop">
            <Plus className="h-4 w-4" /> Add prop
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

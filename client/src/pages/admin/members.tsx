import { useState } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Plus, KeyRound, Trash2, Pencil } from "lucide-react";
import type { PublicUser } from "@shared/schema";

type MemberRow = PublicUser & { playoffPotPaid?: boolean };

export default function AdminMembersPage() {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const { data } = useQuery<{ members: MemberRow[] }>({ queryKey: ["/api/admin/members"] });
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [credentials, setCredentials] = useState<{ email: string; tempPassword: string } | null>(null);
  const [renameTarget, setRenameTarget] = useState<MemberRow | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const addMutation = useMutation({
    mutationFn: async () => {
      const res = await apiRequest("POST", "/api/admin/members", { name, email });
      return res.json();
    },
    onSuccess: (data) => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] });
      setName("");
      setEmail("");
      setOpen(false);
      setCredentials({ email: data.member.email, tempPassword: data.tempPassword });
    },
    onError: (err) => toast({ title: "Couldn't add member", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const resetMutation = useMutation({
    mutationFn: async (id: number) => {
      const res = await apiRequest("POST", `/api/admin/members/${id}/reset-password`);
      return res.json();
    },
    onSuccess: (data) => setCredentials({ email: data.member.email, tempPassword: data.tempPassword }),
  });

  const deleteMutation = useMutation({
    mutationFn: async (id: number) => apiRequest("DELETE", `/api/admin/members/${id}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] }),
  });

  const renameMutation = useMutation({
    mutationFn: async ({ id, name }: { id: number; name: string }) => {
      const res = await apiRequest("PATCH", `/api/admin/members/${id}`, { name });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] });
      setRenameTarget(null);
      toast({ title: "Name updated" });
    },
    onError: (err) => toast({ title: "Couldn't update name", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  // Booted / bought-out members: hides them from the weekly picks grid (and
  // its PDF export) while leaving standings, login, and their historical
  // picks untouched.
  const potMutation = useMutation({
    mutationFn: async ({ id, playoffPotPaid }: { id: number; playoffPotPaid: boolean }) => {
      const res = await apiRequest("PATCH", `/api/admin/members/${id}`, { playoffPotPaid });
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] });
      queryClient.invalidateQueries({ queryKey: ["/api/playoff/standings"] });
    },
    onError: (err) =>
      toast({ title: "Couldn't update the playoff pot", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const gridVisibilityMutation = useMutation({
    mutationFn: async ({ id, hiddenFromGrid }: { id: number; hiddenFromGrid: boolean }) => {
      const res = await apiRequest("PATCH", `/api/admin/members/${id}`, { hiddenFromGrid });
      return res.json();
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["/api/admin/members"] }),
    onError: (err) =>
      toast({ title: "Couldn't update grid visibility", description: err instanceof Error ? err.message : undefined, variant: "destructive" }),
  });

  const members = data?.members ?? [];

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display text-lg font-semibold">Members ({members.length})</h2>
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogTrigger asChild>
            <Button size="sm" data-testid="button-add-member">
              <Plus className="h-4 w-4" /> Add Member
            </Button>
          </DialogTrigger>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Add a member</DialogTitle>
            </DialogHeader>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1.5">
                <Label>Name</Label>
                <Input value={name} onChange={(e) => setName(e.target.value)} data-testid="input-member-name" />
              </div>
              <div className="flex flex-col gap-1.5">
                <Label>Email</Label>
                <Input type="email" value={email} onChange={(e) => setEmail(e.target.value)} data-testid="input-member-email" />
              </div>
            </div>
            <DialogFooter>
              <Button onClick={() => addMutation.mutate()} disabled={!name || !email || addMutation.isPending} data-testid="button-save-member">
                Add Member
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>

      {credentials && (
        <div className="rounded-md border border-accent/40 bg-accent/10 p-3 text-sm" data-testid="text-new-credentials">
          <p className="font-medium">Share these login details:</p>
          <p className="text-muted-foreground">
            Email: <span className="font-mono text-foreground">{credentials.email}</span> · Temp password:{" "}
            <span className="font-mono text-foreground">{credentials.tempPassword}</span>
          </p>
        </div>
      )}

      <div className="flex flex-col gap-2">
        {members.map((m) => (
          <div key={m.id} className="flex flex-col gap-3 rounded-lg border border-card-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between" data-testid={`row-member-${m.id}`}>
            <div className="min-w-0">
              <p className="font-medium">
                {m.name} {m.isAdmin && <Badge variant="outline" className="ml-1 text-[10px]">Admin</Badge>}
                {m.hiddenFromGrid && (
                  <Badge variant="secondary" className="ml-1 text-[10px]">
                    Hidden from grid
                  </Badge>
                )}
                {m.playoffPotPaid && (
                  <Badge variant="secondary" className="ml-1 text-[10px]">
                    In the pot
                  </Badge>
                )}
              </p>
              <p className="text-xs text-muted-foreground">{m.email}</p>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <div
                className="flex items-center gap-1.5"
                title="Paid the $30 playoff side pot for this season. Only an admin can change this."
              >
                <Switch
                  checked={m.playoffPotPaid === true}
                  onCheckedChange={(checked) => potMutation.mutate({ id: m.id, playoffPotPaid: checked })}
                  disabled={potMutation.isPending}
                  data-testid={`switch-playoff-pot-${m.id}`}
                />
                <span className="text-xs text-muted-foreground whitespace-nowrap">Playoff pot</span>
              </div>
              <div
                className="flex items-center gap-1.5"
                title="Excludes this member from the weekly picks grid and its PDF export. Standings and their login are unaffected."
              >
                <Switch
                  checked={m.hiddenFromGrid}
                  onCheckedChange={(checked) => gridVisibilityMutation.mutate({ id: m.id, hiddenFromGrid: checked })}
                  disabled={gridVisibilityMutation.isPending}
                  data-testid={`switch-hide-grid-${m.id}`}
                />
                <span className="text-xs text-muted-foreground whitespace-nowrap">Hide from grid</span>
              </div>
              <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="icon"
                onClick={() => {
                  setRenameTarget(m);
                  setRenameValue(m.name);
                }}
                title="Rename member"
                data-testid={`button-rename-${m.id}`}
              >
                <Pencil className="h-4 w-4" />
              </Button>
              <Button variant="ghost" size="icon" onClick={() => resetMutation.mutate(m.id)} title="Reset password" data-testid={`button-reset-${m.id}`}>
                <KeyRound className="h-4 w-4" />
              </Button>
              {!m.isAdmin && (
                <Button
                  variant="ghost"
                  size="icon"
                  onClick={() => {
                    if (confirm(`Remove ${m.name} from the league?`)) deleteMutation.mutate(m.id);
                  }}
                  title="Remove member"
                  data-testid={`button-delete-${m.id}`}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
              </div>
            </div>
          </div>
        ))}
      </div>

      <Dialog open={!!renameTarget} onOpenChange={(o) => !o && setRenameTarget(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename member</DialogTitle>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label>Name</Label>
            <Input value={renameValue} onChange={(e) => setRenameValue(e.target.value)} data-testid="input-rename-name" />
          </div>
          <DialogFooter>
            <Button
              onClick={() => renameTarget && renameMutation.mutate({ id: renameTarget.id, name: renameValue })}
              disabled={!renameValue.trim() || renameMutation.isPending}
              data-testid="button-save-rename"
            >
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

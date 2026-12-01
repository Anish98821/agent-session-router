import { useCallback, useEffect, useState } from 'react';
import { Check, Network, Pencil, Plus, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  createCluster,
  deleteCluster,
  getClusterMessages,
  listClusters,
  renameCluster,
  setSessionCluster,
  type ClusterMessage,
  type ClusterSummary,
  type SessionRecord,
} from '@/api';
import { BrandMark } from '@/components/Brand';
import { Empty } from '@/components/Empty';
import { StatusDot } from '@/components/StatusDot';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { sessionLabel } from '@/lib/grouping';
import { formatRelative } from '@/lib/paths';
import { statusMeta } from '@/lib/status';
import { cn } from '@/lib/utils';
import { usePoll } from '@/usePoll';

const POLL_MS = 3000;
/** How long a link stays lit after a message crosses it. A little over one
 * poll interval, so a message is never missed between ticks. */
const LIT_MS = 8000;

/**
 * Clusters on the dashboard: each one drawn as the router with its member
 * sessions around it, and the line to a session lit while messages pass.
 *
 * The lit line is foreground ink, not a hue — saturated colour still means
 * session state and nothing else. Owns its own fetching (clusters and their
 * message logs) so the dashboard's session poll stays as it was.
 */
export function ClustersSection({
  sessions,
  onSelectSession,
}: {
  sessions: SessionRecord[];
  onSelectSession: (id: string) => void;
}) {
  const [clusters, setClusters] = useState<ClusterSummary[] | null>(null);
  const [messages, setMessages] = useState<Record<string, ClusterMessage[]>>({});
  const [creating, setCreating] = useState(false);

  const load = useCallback(() => {
    listClusters().then(
      async (raw) => {
        const list = Array.isArray(raw) ? raw : [];
        setClusters(list);
        const logs = await Promise.all(list.map((c) => getClusterMessages(c.id).catch(() => [])));
        setMessages(Object.fromEntries(list.map((c, i) => [c.id, logs[i]])));
      },
      () => setClusters((prev) => prev ?? []),
    );
  }, []);

  useEffect(() => {
    load();
  }, [load]);
  usePoll(load, POLL_MS);

  return (
    <section className="mb-8">
      <div className="mb-3 flex items-center justify-between gap-3">
        <h2 className="label-eyebrow">Clusters</h2>
        <Button variant="outline" size="sm" className="h-8 gap-1.5" onClick={() => setCreating(true)}>
          <Plus className="size-3.5" />
          New cluster
        </Button>
      </div>

      {clusters && clusters.length === 0 ? (
        <Empty icon={Network} title="No clusters" />
      ) : (
        <ul className="grid gap-3 lg:grid-cols-2">
          {(clusters ?? []).map((cluster) => (
            <ClusterCard
              key={cluster.id}
              cluster={cluster}
              sessions={sessions}
              clusters={clusters ?? []}
              messages={messages[cluster.id] ?? []}
              onSelectSession={onSelectSession}
              onChanged={load}
            />
          ))}
        </ul>
      )}

      <NewClusterDialog open={creating} onOpenChange={setCreating} onCreated={load} />
    </section>
  );
}

function NewClusterDialog({
  open,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: () => void;
}) {
  const [name, setName] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) setName('');
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      await createCluster(name.trim());
      toast.success('Cluster created');
      onOpenChange(false);
      onCreated();
    } catch (err) {
      toast.error(`Cluster not created. ${(err as Error).message}`);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>New cluster</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <Input
            autoFocus
            placeholder="Name"
            aria-label="Cluster name"
            value={name}
            maxLength={60}
            onChange={(e) => setName(e.target.value)}
          />
          <DialogFooter>
            <Button type="submit" disabled={!name.trim() || saving}>
              Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ClusterCard({
  cluster,
  sessions,
  clusters,
  messages,
  onSelectSession,
  onChanged,
}: {
  cluster: ClusterSummary;
  sessions: SessionRecord[];
  clusters: ClusterSummary[];
  messages: ClusterMessage[];
  onSelectSession: (id: string) => void;
  onChanged: () => void;
}) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const members = cluster.memberIds.map((id) => byId.get(id)).filter((s): s is SessionRecord => !!s);
  const candidates = sessions.filter((s) => s.clusterId !== cluster.id);
  const clusterName = (id?: string) => clusters.find((c) => c.id === id)?.name;
  const nameOf = (id: string) => {
    const s = byId.get(id);
    return s ? sessionLabel(s) : id.replace(/^sess_/, '').slice(0, 8);
  };

  // Seeded once from the click, never from props — a poll tick must not
  // overwrite a half-typed name (same rule as the session rename editor).
  const [renaming, setRenaming] = useState(false);
  const [draft, setDraft] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    try {
      await renameCluster(cluster.id, draft.trim());
      setRenaming(false);
      onChanged();
    } catch (err) {
      toast.error(`Name not saved. ${(err as Error).message}`);
    }
  }

  async function add(sessionId: string) {
    try {
      await setSessionCluster(sessionId, cluster.id);
      onChanged();
    } catch (err) {
      toast.error(`Session not added. ${(err as Error).message}`);
    }
  }

  async function remove() {
    try {
      await deleteCluster(cluster.id);
      toast.success('Cluster deleted');
      onChanged();
    } catch (err) {
      toast.error(`Cluster not deleted. ${(err as Error).message}`);
    }
  }

  const recent = messages.slice(-4).reverse();

  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-border bg-card">
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        {renaming ? (
          <form onSubmit={saveName} className="flex min-w-0 flex-1 items-center gap-1">
            <Input
              autoFocus
              value={draft}
              maxLength={60}
              aria-label="Cluster name"
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setRenaming(false)}
              className="h-7 text-sm"
            />
            <Button type="submit" variant="ghost" size="icon" className="size-7" aria-label="Save name">
              <Check className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="size-7"
              aria-label="Cancel"
              onClick={() => setRenaming(false)}
            >
              <X className="size-3.5" />
            </Button>
          </form>
        ) : (
          <>
            <span aria-hidden className="h-4 w-0.5 shrink-0 rounded-full bg-foreground" />
            <span className="min-w-0 flex-1 truncate text-sm font-medium">{cluster.name}</span>
            <span className="shrink-0 text-[10px] tabular-nums text-muted-foreground">{members.length}</span>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground max-sm:size-9"
              aria-label={`Rename ${cluster.name}`}
              title="Rename"
              onClick={() => {
                setDraft(cluster.name);
                setRenaming(true);
              }}
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              className="size-7 text-muted-foreground max-sm:size-9"
              aria-label={`Delete ${cluster.name}`}
              title="Delete"
              onClick={() => setConfirmDelete(true)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </>
        )}
      </div>

      <ClusterDiagram members={members} messages={messages} onSelectSession={onSelectSession} />

      {recent.length > 0 && (
        <ul className="space-y-1 border-t border-border px-3 py-2">
          {recent.map((m) => (
            <li key={m.id} className="flex min-w-0 items-baseline gap-2 text-[11px]">
              <span className="shrink-0 text-muted-foreground">
                {nameOf(m.from)} → {nameOf(m.to)}
              </span>
              <span className={cn('min-w-0 flex-1 truncate font-sans', m.blocked && 'text-muted-foreground line-through')}>
                {m.text}
              </span>
              <span className="shrink-0 tabular-nums text-muted-foreground" title={m.at}>
                {m.blocked ? `blocked · ${m.blocked}` : formatRelative(m.at)}
              </span>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-auto border-t border-border p-2">
        {/* Controlled with a fixed empty value: it is an action, not a field, so
            it always reads "Add session" again after one is picked. */}
        <Select value="" onValueChange={add} disabled={candidates.length === 0}>
          <SelectTrigger size="sm" className="h-8 w-full text-xs" aria-label={`Add a session to ${cluster.name}`}>
            <SelectValue placeholder={candidates.length === 0 ? 'No sessions to add' : 'Add session'} />
          </SelectTrigger>
          <SelectContent position="popper">
            {candidates.map((s) => (
              <SelectItem key={s.id} value={s.id}>
                <StatusDot status={s.status} />
                <span className="truncate">{sessionLabel(s)}</span>
                {s.clusterId && (
                  <span className="text-[10px] text-muted-foreground">in {clusterName(s.clusterId)}</span>
                )}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {cluster.name}?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              Its sessions keep running but can no longer message each other.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void remove()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}

/** Where member `index` of `count` sits around the hub, in percent of the
 * diagram box. Starts at the top and goes clockwise. The horizontal radius is
 * kept well inside the box so a node at 3 or 9 o'clock doesn't spill out at
 * 320px. */
function position(index: number, count: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / Math.max(count, 1);
  return { x: 50 + 31 * Math.cos(angle), y: 50 + 36 * Math.sin(angle) };
}

/**
 * The router in the middle, members around it. Lines are drawn in an SVG whose
 * viewBox is the same 0–100 percent space the HTML nodes are positioned in, so
 * the two line up at any width without measuring anything. Messages always go
 * through the router, so every line runs hub-to-member — which is also the
 * truth about the architecture, not just a layout choice.
 */
function ClusterDiagram({
  members,
  messages,
  onSelectSession,
}: {
  members: SessionRecord[];
  messages: ClusterMessage[];
  onSelectSession: (id: string) => void;
}) {
  const now = Date.now();
  const lit = new Set<string>();
  for (const m of messages) {
    if (m.blocked || now - new Date(m.at).getTime() > LIT_MS) continue;
    lit.add(m.from);
    lit.add(m.to);
  }

  return (
    <div className="relative h-60 overflow-hidden sm:h-64">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full" aria-hidden>
        {members.map((s, i) => {
          const p = position(i, members.length);
          const active = lit.has(s.id);
          return (
            <line
              key={s.id}
              x1={50}
              y1={50}
              x2={p.x}
              y2={p.y}
              vectorEffect="non-scaling-stroke"
              className={cn(
                'transition-[stroke,stroke-width] duration-500',
                active ? 'stroke-foreground [stroke-dasharray:4_3] motion-safe:animate-[cluster-flow_0.8s_linear_infinite]' : 'stroke-border',
              )}
              strokeWidth={active ? 2 : 1}
            />
          );
        })}
      </svg>

      <div
        className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1 rounded-full border border-border bg-background p-2.5"
        title="Every message goes through the router"
      >
        <BrandMark className="size-5" />
      </div>

      {members.length === 0 && (
        <p className="absolute inset-x-0 bottom-3 text-center font-sans text-xs text-muted-foreground">No sessions</p>
      )}

      {members.map((s, i) => {
        const p = position(i, members.length);
        const meta = statusMeta(s.status);
        return (
          <button
            key={s.id}
            type="button"
            onClick={() => onSelectSession(s.id)}
            title={s.workDir}
            style={{ left: `${p.x}%`, top: `${p.y}%` }}
            className={cn(
              'absolute flex w-28 -translate-x-1/2 -translate-y-1/2 flex-col gap-0.5 rounded-md border border-border bg-background px-2 py-1.5 text-left',
              'border-l-2 hover:border-foreground/30 hover:bg-accent',
              meta.edge,
              lit.has(s.id) && 'border-foreground/40',
            )}
          >
            <span className="truncate text-xs font-medium">{sessionLabel(s)}</span>
            <StatusDot status={s.status} showLabel className="[&>span:last-child]:text-[10px]" />
          </button>
        );
      })}
    </div>
  );
}

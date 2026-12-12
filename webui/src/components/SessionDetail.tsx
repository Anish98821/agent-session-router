import { Suspense, lazy, useCallback, useEffect, useState } from "react";
import { Check, CircleAlert, Copy, Pencil, Power, RotateCcw, SearchX, Send, Terminal, Trash2 } from "lucide-react";
import { Empty } from "@/components/Empty";
import { ROUTES, useLinkProps } from "@/lib/router";
import { toast } from "sonner";
import {
  deleteSession as apiDeleteSession,
  getSession,
  getSessionEvents,
  listClusters,
  renameSession,
  resumeSession,
  sendWebhook,
  setSessionCluster,
} from "@/api";
import type { ClusterSummary, SessionRecord } from "@/api";
import {
  EventTimeline,
  mergeTimeline,
  type TimelineItem,
} from "@/components/EventTimeline";
import { StatusDot } from "@/components/StatusDot";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { basename, formatAbsolute, samePath, truncateMiddle } from "@/lib/paths";
import { useDocumentTitle } from "@/components/Page";
import { usePoll } from "@/usePoll";
import { useFeatures } from "@/lib/features";

const POLL_MS = 3000;

// xterm and its addon are ~340 kB — more than the rest of the app combined,
// for a tab most sessions never open. Split it out so it is fetched only when
// someone actually opens a terminal.
const SessionTerminal = lazy(() =>
  import("@/components/SessionTerminal").then((m) => ({ default: m.SessionTerminal })),
);

function pidOf(record: SessionRecord): number | undefined {
  const info = record.adapterInfo as { pid?: number };
  return info && typeof info.pid === "number" ? info.pid : undefined;
}

/** The port the session's MCP channel subprocess bound. Absent means the
 * channel never came up — the most common way a session exists but can't
 * receive events — so Details says so in words rather than omitting the row. */
function channelPortOf(record: SessionRecord): number | undefined {
  const info = record.adapterInfo as { channelPort?: number };
  return info && typeof info.channelPort === "number" ? info.channelPort : undefined;
}

function MetaRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex gap-3 py-1.5 text-xs">
      <span className="w-24 shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 break-words">{children}</span>
    </div>
  );
}

export function SessionDetail({
  sessionId,
  onDeleted,
}: {
  sessionId: string;
  onDeleted: () => void;
}) {
  const [record, setRecord] = useState<SessionRecord | null>(null);
  const [timeline, setTimeline] = useState<TimelineItem[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const dashboardLink = useLinkProps(ROUTES.dashboard);

  // Composer state lives in React, not the DOM. That is the entire reason the
  // legacy focus/IME workaround is gone: a poll tick re-renders with new data
  // but never unmounts the input, so value, focus, selection and composition
  // all survive. test/unit/webui/sessionDetail.test.tsx pins this.
  const [content, setContent] = useState("");
  const [sending, setSending] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [resuming, setResuming] = useState(false);
  const [tab, setTab] = useState("overview");

  // The rename editor is opened explicitly and seeded once, from the click —
  // never synced from `record` while it is open. A poll tick lands every 3s and
  // would otherwise overwrite half-typed input with the server's current name,
  // which is the composer bug in a different costume. Closing it is the only
  // thing that discards the draft.
  const [renaming, setRenaming] = useState(false);
  const [draftName, setDraftName] = useState("");
  const [savingName, setSavingName] = useState(false);
  // Fetched on mount and again whenever the picker opens, rather than on the
  // poll: the list only matters at the moment you choose from it.
  const features = useFeatures();
  const [clusters, setClusters] = useState<ClusterSummary[]>([]);
  const loadClusters = useCallback(() => {
    if (!features.clusters) return;
    listClusters().then(
      (list) => setClusters(Array.isArray(list) ? list : []),
      () => setClusters([]),
    );
  }, [features.clusters]);
  useEffect(() => {
    loadClusters();
  }, [loadClusters]);

  // App renders this with key={sessionId}, so switching sessions remounts the
  // pane — which discards composer state and makes in-flight responses
  // harmless without any cancellation bookkeeping.
  const load = useCallback(() => {
    Promise.all([getSession(sessionId), getSessionEvents(sessionId)]).then(
      ([rec, events]) => {
        setRecord(rec);
        setLoadError(null);
        setTimeline(mergeTimeline(events.events, events.replies));
      },
      (err: Error) => setLoadError(err.message),
    );
  }, [sessionId]);

  // Before the early returns below, as hooks must be. Names the tab after the
  // session, so several open sessions are tellable apart in the tab strip.
  useDocumentTitle(record ? record.name || basename(record.workDir) : undefined);

  useEffect(() => {
    load();
  }, [load]);
  usePoll(load, POLL_MS);

  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(id);
  }, [copied]);

  if (loadError) {
    // Sessions have addresses now, so a stale link is the usual way here.
    const missing = /not found|no session|unknown session|HTTP 404/i.test(loadError);
    return (
      <div className="flex h-full items-center justify-center">
        <Empty icon={SearchX} title={missing ? 'Session not found' : 'Couldn’t load this session'}>
          {!missing && <p className="text-xs text-muted-foreground">{loadError}</p>}
          <Button asChild variant="outline" size="sm" className="mt-1 h-8">
            <a {...dashboardLink}>Back to dashboard</a>
          </Button>
        </Empty>
      </div>
    );
  }

  if (!record) {
    return (
      <div className="space-y-3 p-6">
        <Skeleton className="h-7 w-64" />
        <Skeleton className="h-4 w-96" />
        <Skeleton className="h-12 w-full" />
      </div>
    );
  }

  const webhookUrl = `${window.location.origin}/webhooks/${record.id}`;
  const isRunning = record.status === "running";
  const pid = pidOf(record);
  // Terminal access is an optional adapter capability (the server answers 501
  // for adapters without a pty), and a stopped session has no process to
  // attach to. Mirror both here rather than offering a tab that can only fail.
  const hasTerminal = record.agentType === "claude" && isRunning;
  // What this session is called, everywhere in this pane. Falls back to the
  // folder rather than the id: an unnamed session still has to be recognisable.
  const title = record.name || basename(record.workDir);

  async function copyEndpoint() {
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopied(true);
      toast.success("Endpoint copied");
    } catch {
      // Clipboard API is unavailable outside secure contexts — select the
      // field so the user can still copy it by hand.
      document.querySelector<HTMLInputElement>("#endpoint")?.select();
      toast.info("Press Ctrl/Cmd+C to copy the selected endpoint");
    }
  }

  async function changeCluster(value: string) {
    const clusterId = value === "none" ? null : value;
    try {
      await setSessionCluster(sessionId, clusterId);
      load();
      toast.success(
        clusterId
          ? `Added to ${clusters.find((c) => c.id === clusterId)?.name ?? "cluster"}`
          : "Removed from cluster",
      );
    } catch (err) {
      toast.error(`Cluster not changed. ${(err as Error).message}`);
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = content.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      await sendWebhook(sessionId, trimmed);
      setContent("");
      load();
      toast.success("Event sent");
    } catch (err) {
      toast.error(`Event not sent. ${(err as Error).message}`);
    } finally {
      setSending(false);
    }
  }

  async function onResume() {
    if (resuming) return;
    setResuming(true);
    try {
      await resumeSession(sessionId);
      load();
      toast.success("Session resuming");
    } catch (err) {
      toast.error(`Session not resumed. ${(err as Error).message}`);
    } finally {
      setResuming(false);
    }
  }

  function startRename() {
    setDraftName(record?.name ?? "");
    setRenaming(true);
  }

  async function saveName(e: React.FormEvent) {
    e.preventDefault();
    if (savingName) return;
    const trimmed = draftName.trim();
    setSavingName(true);
    try {
      // Empty clears it. The server collapses "" and null to the same thing, so
      // there is no separate "remove the name" action that could disagree.
      await renameSession(sessionId, trimmed || null);
      setRenaming(false);
      load();
      toast.success(trimmed ? "Session renamed" : "Name cleared");
    } catch (err) {
      // Deliberately left open with the draft intact: the typed name is the
      // one thing here the operator cannot get back by retrying.
      toast.error(`Session not renamed. ${(err as Error).message}`);
    } finally {
      setSavingName(false);
    }
  }

  async function confirmDelete() {
    try {
      await apiDeleteSession(sessionId);
      setConfirmOpen(false);
      toast.success("Session removed");
      onDeleted();
    } catch (err) {
      setConfirmOpen(false);
      toast.error(`Session not removed. ${(err as Error).message}`);
    }
  }

  return (
    <div className="mx-auto max-w-4xl px-4 py-6 sm:px-6 sm:py-8">
      <header className="mb-4">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            {/* Only when the session sits *below* its project root — otherwise
                this would just repeat the title one line above itself. */}
            {record.projectRoot && !samePath(record.projectRoot, record.workDir) && (
              <div className="label-eyebrow mb-0.5 truncate" title={record.projectRoot}>
                {basename(record.projectRoot)}
              </div>
            )}
            {renaming ? (
              <form onSubmit={saveName} className="flex items-center gap-1.5">
                <Input
                  autoFocus
                  aria-label="Session name"
                  value={draftName}
                  maxLength={80}
                  disabled={savingName}
                  onChange={(e) => setDraftName(e.target.value)}
                  // Escape cancels, matching every other dismissable surface in
                  // the app. Enter submits via the form, so both halves of the
                  // gesture work without a keymap of their own.
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setRenaming(false);
                  }}
                  placeholder={basename(record.workDir)}
                  className="h-8"
                />
                <Button
                  type="submit"
                  size="sm"
                  variant="outline"
                  className="h-8 shrink-0"
                  disabled={savingName}
                >
                  {savingName ? "Saving" : "Save"}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-8 shrink-0"
                  disabled={savingName}
                  onClick={() => setRenaming(false)}
                >
                  Cancel
                </Button>
              </form>
            ) : (
              <div className="flex min-w-0 items-center gap-1.5">
                <h1 className="truncate text-xl font-medium tracking-tight">
                  {title}
                </h1>
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
                  onClick={startRename}
                  aria-label={record.name ? "Rename session" : "Name this session"}
                  title={record.name ? "Rename session" : "Name this session"}
                >
                  <Pencil className="size-3.5" />
                </Button>
              </div>
            )}
            {/* One line, never wrapped mid-segment: a deep Windows path used
                to break across two lines at an arbitrary character. The end
                of a path is the part that identifies it, so the start is what
                gets elided; the full value is on hover. */}
            <p
              className="mt-0.5 truncate font-mono text-xs text-muted-foreground"
              title={record.workDir}
            >
              {truncateMiddle(record.workDir, 72)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <StatusDot status={record.status} showLabel />
            {/* Only offered when the server says the agent's conversation is
                actually still on disk — see SessionRegistry.computeResumable.
                Greyscale like every other control: saturated colour is
                reserved for session state. */}
            {record.resumable && (
              <Button
                variant="outline"
                size="sm"
                onClick={onResume}
                disabled={resuming}
                title="Relaunch this agent with its conversation intact"
              >
                <RotateCcw className="mr-1.5 size-3.5" />
                {resuming ? "Resuming…" : "Resume"}
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              className="size-8 text-muted-foreground hover:text-destructive"
              onClick={() => setConfirmOpen(true)}
              aria-label="Remove session"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>
      </header>


      {record.lastError &&
        (/^Router restarted/.test(record.lastError) && record.status !== "error" ? (
          // A restart is routine, not a failure: say what happened in one
          // muted line. Resume is already in the header.
          <div className="mt-3 flex items-center gap-2 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            <Power className="size-3.5 shrink-0" />
            <span>Stopped by a router restart</span>
          </div>
        ) : (
          <div className="mt-3 overflow-hidden rounded-md border border-signal-error/30 bg-signal-error/5">
            <div className="flex items-center gap-2 px-3 pb-1 pt-2.5">
              <CircleAlert className="size-4 shrink-0 text-signal-error" />
              <span className="flex-1 text-sm font-medium text-signal-error">
                {record.status === "error" ? "Failed to start" : "Last error"}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="size-7 text-muted-foreground hover:text-foreground"
                aria-label="Copy error"
                title="Copy error"
                onClick={() =>
                  void navigator.clipboard
                    .writeText(record.lastError ?? "")
                    .then(() => toast.success("Copied"), () => toast.error("Couldn't copy"))
                }
              >
                <Copy className="size-3.5" />
              </Button>
            </div>
            {/* Selectable and wrapping on purpose: this carries CLI output people
                need to copy into an issue. */}
            <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words px-3 pb-3 pl-9 font-mono text-xs leading-relaxed text-foreground/80">
              {record.lastError}
            </pre>
          </div>
        ))}

      <Tabs value={tab} onValueChange={setTab} className="mt-5">
        {/* At 320px the three tabs are ~2px wider than the viewport and the
            Terminal tab gets clipped. Let the strip scroll inside its own
            container rather than clip or force the page sideways. */}
        <div className="no-scrollbar -mx-1 overflow-x-auto overflow-y-hidden px-1">
          <TabsList>
            <TabsTrigger value="overview">Overview</TabsTrigger>
            <TabsTrigger value="activity">
              Activity{timeline.length > 0 ? ` (${timeline.length})` : ""}
            </TabsTrigger>
            {/* Disabled rather than hidden when the agent has no pty, so the
              pane keeps the same shape across adapters. */}
            <TabsTrigger
              value="terminal"
              disabled={!hasTerminal}
              title={
                hasTerminal
                  ? "Live view of the agent's terminal"
                  : `The ${record.agentType} adapter has no terminal`
              }
            >
              <Terminal className="mr-1.5 size-3.5" />
              Terminal
            </TabsTrigger>
          </TabsList>
        </div>

        <TabsContent value="overview" className="mt-4 space-y-6">
          <section>
            <h2 className="label-eyebrow mb-2">Endpoint</h2>
            <div className="flex gap-2">
              <Input
                id="endpoint"
                readOnly
                value={webhookUrl}
                className="h-8 font-mono text-xs"
                onFocus={(e) => e.currentTarget.select()}
              />
              <Button
                variant="outline"
                size="sm"
                className="h-8 shrink-0 gap-1.5"
                onClick={copyEndpoint}
              >
                {copied ? (
                  <Check className="size-3.5" />
                ) : (
                  <Copy className="size-3.5" />
                )}
                {copied ? "Copied" : "Copy"}
              </Button>
            </div>
            {!isRunning && (
              <p className="mt-1.5 font-sans text-xs text-muted-foreground">
                Not running.
              </p>
            )}

            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
                Show curl example
              </summary>
              <pre className="mt-2 overflow-x-auto rounded-md border border-border bg-card p-3 text-xs leading-relaxed">
                {`curl -X POST ${webhookUrl} \\
  -H 'content-type: application/json' \\
  -d '{"content":"...","callback_url":"https://..."}'`}
              </pre>
            </details>
          </section>

          <section>
            <h2 className="label-eyebrow mb-2">Send a test event</h2>
            <form className="flex gap-2" onSubmit={onSubmit}>
              <Input
                name="content"
                placeholder="Event content..."
                disabled={!isRunning}
                value={content}
                onChange={(e) => setContent(e.target.value)}
                className="h-8 text-xs"
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                className="h-8 shrink-0 gap-1.5"
                disabled={!isRunning || sending}
              >
                <Send className="size-3.5" />
                {sending ? "Sending" : "Send"}
              </Button>
            </form>
          </section>

          {features.clusters && (
            <section>
              <h2 className="label-eyebrow mb-2">Cluster</h2>
              <Select
                value={record.clusterId ?? "none"}
                onValueChange={(v) => void changeCluster(v)}
                onOpenChange={(open) => open && loadClusters()}
              >
                <SelectTrigger size="sm" className="h-8 w-full text-xs sm:w-64" aria-label="Cluster">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  <SelectItem value="none">None</SelectItem>
                  {/* The current cluster is listed even before the fetch lands,
                      so the trigger never shows a blank for a valid id. */}
                  {record.clusterId && !clusters.some((c) => c.id === record.clusterId) && (
                    <SelectItem value={record.clusterId}>…</SelectItem>
                  )}
                  {clusters.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </section>
          )}

          <section>
            <h2 className="label-eyebrow mb-1">Details</h2>
            <div className="divide-y divide-border">
              <MetaRow label="Session id">
                <code className="text-xs">{record.id}</code>
              </MetaRow>
              <MetaRow label="Agent">{record.agentType}</MetaRow>
              <MetaRow label="Status">{record.status}</MetaRow>
              <MetaRow label="PID">
                {pid !== undefined ? (
                  <code className="text-xs">{pid}</code>
                ) : (
                  <span className="text-muted-foreground">no process</span>
                )}
              </MetaRow>
              <MetaRow label="Channel port">
                {channelPortOf(record) !== undefined ? (
                  <code className="text-xs">{channelPortOf(record)}</code>
                ) : (
                  <span className="text-muted-foreground">not bound</span>
                )}
              </MetaRow>
              {/* Readable local time, with the exact ISO value one hover away —
                  a raw timestamp is precise but nobody parses it at a glance. */}
              <MetaRow label="Created">
                <span title={record.createdAt}>
                  {formatAbsolute(record.createdAt)}
                </span>
              </MetaRow>
              <MetaRow label="Updated">
                <span title={record.updatedAt}>
                  {formatAbsolute(record.updatedAt)}
                </span>
              </MetaRow>
              {Object.keys(record.metadata ?? {}).length > 0 && (
                <MetaRow label="Metadata">
                  <span className="text-muted-foreground">
                    {JSON.stringify(record.metadata)}
                  </span>
                </MetaRow>
              )}
            </div>
          </section>
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          <EventTimeline items={timeline} />
        </TabsContent>

        <TabsContent value="terminal" className="mt-4">
          {/* Mounted only while the tab is active, so switching away closes
              the socket and detaches server-side. Detaching never stops the
              agent. */}
          {tab === "terminal" && (
            <Suspense
              fallback={<Skeleton className="h-[60vh] min-h-64 w-full" />}
            >
              <SessionTerminal sessionId={sessionId} />
            </Suspense>
          )}
        </TabsContent>
      </Tabs>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this session?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              {/* Named first when it has a name: the whole point of naming a
                  session is knowing which one you are about to kill. */}
              {record.name && (
                <>
                  Removes <span className="font-mono">{record.name}</span>.{" "}
                </>
              )}
              This kills the {record.agentType} process running in{" "}
              <span className="font-mono">{basename(record.workDir)}</span> and
              deletes its event history. The working directory itself is not
              touched.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

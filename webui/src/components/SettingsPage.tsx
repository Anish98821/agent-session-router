import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, Loader2, Lock, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { authStatus, clearPin, clearToken, createKey, listKeys, revokeKey, setPin } from '@/api';
import type { ApiKey, AuthStatus, KeyScope } from '@/api';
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Page, PageHeader } from '@/components/Page';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { formatRelative } from '@/lib/paths';
import { cn } from '@/lib/utils';

/**
 * `/settings`: API keys and the web UI PIN, each a section with its heading in
 * a side column. Creating a key and setting the PIN happen in dialogs.
 *
 * A created key's plaintext exists in this component and nowhere else: the
 * server keeps only a hash and returns the secret exactly once. The create
 * dialog turns into the reveal, and closing it drops the value for good.
 */

const SCOPES: Record<KeyScope, { label: string; hint: string }> = {
  admin: { label: 'Admin', hint: 'Full access' },
  webhook: { label: 'Webhook', hint: 'Post events only' },
};

const destructive = 'bg-destructive text-destructive-foreground hover:bg-destructive/90';

export function SettingsPage({
  onAuthChanged,
}: {
  /** Lets the shell re-evaluate whether a Sign-out control should exist. */
  onAuthChanged: (status: AuthStatus) => void;
}) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [currentKeyId, setCurrentKeyId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<ApiKey | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [confirmClearPin, setConfirmClearPin] = useState(false);

  /**
   * Held in a ref so `refresh` has a STABLE identity. App passes an inline
   * lambda; if the load effect depended on it, it would re-fire right after a
   * key is created and wipe the one-shot reveal before it could be copied.
   * That happened live, and the settingsPage test guards it.
   */
  const onAuthChangedRef = useRef(onAuthChanged);
  useEffect(() => {
    onAuthChangedRef.current = onAuthChanged;
  });

  const refresh = useCallback(async () => {
    const next = await authStatus();
    setStatus(next);
    onAuthChangedRef.current(next);
    if (next.canManageKeys && next.required) {
      const listed = await listKeys();
      setKeys(listed.keys);
      setCurrentKeyId(listed.currentKeyId);
    } else {
      setKeys([]);
      setCurrentKeyId(null);
    }
  }, []);

  useEffect(() => {
    refresh().catch(() => setStatus(null));
  }, [refresh]);

  /** Runs an action with the busy flag, a toast on failure, then a refresh. */
  async function run(action: () => Promise<unknown>, done?: string) {
    setBusy(true);
    try {
      await action();
      if (done) toast.success(done);
      await refresh();
      return true;
    } catch (err) {
      toast.error((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const envManaged = status?.source === 'env';
  const adminCount = keys.filter((k) => k.scope === 'admin').length;

  return (
    <Page>
      <PageHeader title="Settings" />

      <div className="@container divide-y divide-border">
        <Section title="API keys">
          {envManaged ? (
            <Card>
              <p className="px-4 py-3.5 text-sm text-muted-foreground">
                Managed by <code className="text-foreground">ROUTER_AUTH_TOKEN</code>.
              </p>
            </Card>
          ) : (
            <>
              <Card>
                <CardHead
                  title={status?.required ? `${keys.length} key${keys.length === 1 ? '' : 's'}` : 'Off'}
                  action={
                    <Button size="sm" className="h-8 gap-1.5" onClick={() => setCreateOpen(true)}>
                      <Plus className="size-3.5" />
                      New key
                    </Button>
                  }
                />
                {status?.required ? (
                  <ul className="divide-y divide-border">
                    {keys.map((key) => {
                      const isCurrent = key.id === currentKeyId;
                      const isLastAdmin = key.scope === 'admin' && adminCount === 1;
                      return (
                        <li key={key.id} className="flex items-center gap-3 px-4 py-3">
                          <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                            <KeyRound className="size-3.5" />
                          </span>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium">{key.name}</span>
                              <span className="shrink-0 rounded border border-border px-1.5 text-[10px] text-muted-foreground">
                                {SCOPES[key.scope].label}
                              </span>
                              {isCurrent && (
                                <span className="shrink-0 rounded bg-primary/10 px-1.5 text-[10px] text-primary">
                                  This browser
                                </span>
                              )}
                            </div>
                            <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                              <code>asr_{key.id}…</code>
                              <span aria-hidden>·</span>
                              <span>created {formatRelative(key.createdAt)}</span>
                              <span aria-hidden>·</span>
                              <span>
                                {key.lastUsedAt ? `used ${formatRelative(key.lastUsedAt)}` : 'never used'}
                              </span>
                            </div>
                          </div>
                          <Button
                            variant="ghost"
                            size="icon"
                            className="size-8 shrink-0 text-muted-foreground hover:text-destructive"
                            disabled={busy || isLastAdmin}
                            onClick={() => setPendingRevoke(key)}
                            aria-label={
                              isLastAdmin
                                ? `Cannot revoke ${key.name} — it is the last admin key`
                                : `Revoke ${key.name}`
                            }
                            title={isLastAdmin ? 'Create another admin key first' : 'Revoke'}
                          >
                            <Trash2 className="size-3.5" />
                          </Button>
                        </li>
                      );
                    })}
                  </ul>
                ) : (
                  <p className="px-4 py-3.5 text-sm text-muted-foreground">
                    No key set — anyone on this machine has full access.
                  </p>
                )}
              </Card>
              {status?.required && (
                <div className="mt-3 flex justify-end">
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    onClick={() => setConfirmClear(true)}
                  >
                    Turn off authentication
                  </Button>
                </div>
              )}
            </>
          )}
        </Section>

        {/* A second factor over this browser, not a credential: it never
            applies to bearer-token API calls, so webhook senders keep working. */}
        <Section title="Web UI PIN">
          <Card>
            <div className="flex items-center gap-3 px-4 py-3.5 max-sm:flex-wrap">
              <span
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-md',
                  status?.pinRequired ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
                )}
              >
                <Lock className="size-3.5" />
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">{status?.pinRequired ? 'On' : 'Off'}</p>
                <p className="text-[11px] text-muted-foreground">Locks after 30 minutes idle</p>
              </div>
              <div className="flex shrink-0 gap-1.5">
                {status?.pinRequired && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-8 text-muted-foreground hover:text-destructive"
                    disabled={busy}
                    onClick={() => setConfirmClearPin(true)}
                  >
                    Remove
                  </Button>
                )}
                <Button variant="outline" size="sm" className="h-8" disabled={busy} onClick={() => setPinOpen(true)}>
                  {status?.pinRequired ? 'Change PIN' : 'Set PIN'}
                </Button>
              </div>
            </div>
          </Card>
        </Section>
      </div>

      <CreateKeyDialog
        open={createOpen}
        onOpenChange={setCreateOpen}
        onCreate={async (name, scope) => {
          const created = await createKey(name, scope);
          await refresh();
          return created;
        }}
      />

      <PinDialog
        open={pinOpen}
        onOpenChange={setPinOpen}
        changing={!!status?.pinRequired}
        onSave={async (pin) => {
          const ok = await run(() => setPin(pin), status?.pinRequired ? 'PIN changed' : 'PIN set');
          if (ok) setPinOpen(false);
        }}
      />

      <Confirm
        open={confirmClearPin}
        onOpenChange={setConfirmClearPin}
        title="Remove the web UI PIN?"
        description="The UI will no longer lock when idle."
        cancel="Keep the PIN"
        action="Remove PIN"
        onConfirm={() => void run(clearPin, 'PIN removed').then(() => setConfirmClearPin(false))}
      />

      <Confirm
        open={pendingRevoke !== null}
        onOpenChange={(next) => !next && setPendingRevoke(null)}
        title={`Revoke “${pendingRevoke?.name ?? ''}”?`}
        description={
          pendingRevoke?.id === currentKeyId
            ? 'This browser is signed in with it and will be signed out.'
            : 'Anything using it stops working immediately.'
        }
        cancel="Keep it"
        action="Revoke"
        onConfirm={() => {
          const key = pendingRevoke;
          if (key) void run(() => revokeKey(key.id), `Key "${key.name}" revoked`).then(() => setPendingRevoke(null));
        }}
      />

      <Confirm
        open={confirmClear}
        onOpenChange={setConfirmClear}
        title="Turn off authentication?"
        description="All keys are deleted and the router accepts any request."
        cancel="Keep it on"
        action="Turn off"
        onConfirm={() => void run(clearToken, 'Authentication turned off').then(() => setConfirmClear(false))}
      />
    </Page>
  );
}

/** Side heading on the left, content on the right. Keyed to the content
 * width (a container query), not the window, so a snapped window still gets
 * the side column; only a genuinely narrow pane stacks. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="grid gap-3 py-8 first:pt-2 @xl:grid-cols-[10rem_minmax(0,1fr)] @xl:gap-8">
      <h2 className="text-sm font-semibold @xl:pt-2.5">{title}</h2>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="overflow-hidden rounded-lg border border-border bg-card">{children}</div>;
}

function CardHead({ title, action }: { title: string; action: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-2.5">
      <span className="text-xs text-muted-foreground">{title}</span>
      {action}
    </div>
  );
}

function Confirm({
  open,
  onOpenChange,
  title,
  description,
  cancel,
  action,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: string;
  cancel: string;
  action: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} className={destructive}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Name and scope, then the one-time reveal in the same dialog. */
function CreateKeyDialog({
  open,
  onOpenChange,
  onCreate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreate: (name: string, scope: KeyScope) => Promise<{ token: string; key: ApiKey }>;
}) {
  const [name, setName] = useState('');
  const [scope, setScope] = useState<KeyScope>('admin');
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<{ token: string; key: ApiKey } | null>(null);
  const [copied, setCopied] = useState(false);

  function close(next: boolean) {
    if (busy) return;
    onOpenChange(next);
    if (!next) {
      // The secret leaves memory with the dialog.
      setFresh(null);
      setName('');
      setScope('admin');
      setCopied(false);
    }
  }

  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success('Key copied');
    } catch {
      // No clipboard outside secure contexts; the field is selectable.
      document.querySelector<HTMLInputElement>('#fresh-token')?.select();
      toast.info('Press Ctrl/Cmd+C to copy the selected key');
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const created = await onCreate(name, scope);
      setFresh(created);
      // Copy now: this is the only moment the value exists.
      await copy(created.token);
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-w-md">
        {fresh ? (
          <>
            <DialogHeader>
              <DialogTitle>Copy “{fresh.key.name}”</DialogTitle>
              <DialogDescription>Copied. It won&rsquo;t be shown again.</DialogDescription>
            </DialogHeader>
            <div className="flex gap-2">
              <Input
                id="fresh-token"
                readOnly
                value={fresh.token}
                autoFocus
                onFocus={(e) => e.currentTarget.select()}
                className="font-mono text-xs"
              />
              <Button
                variant="outline"
                size="icon"
                onClick={() => void copy(fresh.token)}
                className="shrink-0"
                aria-label="Copy key"
              >
                {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
              </Button>
            </div>
            <DialogFooter>
              <Button onClick={() => close(false)}>Done</Button>
            </DialogFooter>
          </>
        ) : (
          <form onSubmit={submit} className="grid gap-4">
            <DialogHeader>
              <DialogTitle>New key</DialogTitle>
              <DialogDescription className="sr-only">Name the key and choose its scope.</DialogDescription>
            </DialogHeader>
            <div className="space-y-1.5">
              <Label htmlFor="key-name">Name</Label>
              <Input
                id="key-name"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="github-actions"
                maxLength={80}
                autoFocus
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="key-scope">Scope</Label>
              <Select value={scope} onValueChange={(v) => setScope(v as KeyScope)}>
                <SelectTrigger id="key-scope" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent position="popper">
                  {(Object.keys(SCOPES) as KeyScope[]).map((s) => (
                    <SelectItem key={s} value={s}>
                      {SCOPES[s].label}
                      <span className="text-xs text-muted-foreground">{SCOPES[s].hint}</span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => close(false)} disabled={busy}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy} className="gap-1.5">
                {busy && <Loader2 className="size-3.5 animate-spin" />}
                Create key
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** Six digits, entered twice. */
function PinDialog({
  open,
  onOpenChange,
  changing,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  changing: boolean;
  onSave: (pin: string) => Promise<void>;
}) {
  const [pin, setPinValue] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const mismatch = again.length === 6 && pin !== again;

  useEffect(() => {
    if (!open) {
      setPinValue('');
      setAgain('');
    }
  }, [open]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || pin.length !== 6 || pin !== again) return;
    setBusy(true);
    try {
      await onSave(pin);
    } finally {
      setBusy(false);
    }
  }

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);
  const field = 'h-11 text-center font-mono text-lg tracking-[0.5em] md:text-lg';

  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogContent className="max-w-sm">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{changing ? 'Change PIN' : 'Set PIN'}</DialogTitle>
            <DialogDescription className="sr-only">Enter a six-digit PIN twice.</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="pin-value">{changing ? 'New PIN' : 'PIN'}</Label>
            <Input
              id="pin-value"
              value={pin}
              onChange={(e) => setPinValue(digits(e.target.value))}
              inputMode="numeric"
              autoComplete="off"
              type="password"
              placeholder="••••••"
              autoFocus
              className={field}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="pin-again">Confirm</Label>
            <Input
              id="pin-again"
              value={again}
              onChange={(e) => setAgain(digits(e.target.value))}
              inputMode="numeric"
              autoComplete="off"
              type="password"
              placeholder="••••••"
              aria-invalid={mismatch || undefined}
              className={field}
            />
            <p className="min-h-4 text-xs text-signal-error" role="alert">
              {mismatch ? "PINs don't match" : ''}
            </p>
          </div>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || pin.length !== 6 || pin !== again} className="gap-1.5">
              {busy && <Loader2 className="size-3.5 animate-spin" />}
              {changing ? 'Change PIN' : 'Set PIN'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

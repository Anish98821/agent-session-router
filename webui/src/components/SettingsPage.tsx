import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, KeyRound, Loader2, Lock, Plus, RotateCw, ShieldCheck, Trash2, TriangleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { authStatus, clearPin, createKey, listKeys, revokeKey, rotateKey, setPin } from '@/api';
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
import { Switch } from '@/components/ui/switch';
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
 * `/settings`: API keys and the web UI PIN, each a section with its heading on
 * top. Creating a key and setting the PIN happen in dialogs.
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
  const [pendingRotate, setPendingRotate] = useState<ApiKey | null>(null);
  const [revealed, setRevealed] = useState<{ token: string; key: ApiKey } | null>(null);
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

      <div className="divide-y divide-border">
        <Section title="API keys">
          <Card>
            {envManaged && (
              <p className="flex items-center gap-2 px-4 py-3 text-sm text-muted-foreground">
                <ShieldCheck className="size-4 shrink-0" />
                <span>
                  Managed by <code>ROUTER_AUTH_TOKEN</code>
                </span>
              </p>
            )}
            {status !== null && !envManaged && (
              <>
                <CardHead
                  title={`${keys.length} key${keys.length === 1 ? '' : 's'}`}
                  action={
                    <Button size="sm" className="h-8 gap-1.5" onClick={() => setCreateOpen(true)}>
                      <Plus className="size-3.5" />
                      New key
                    </Button>
                  }
                />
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
                            {key.primary && (
                              <span className="shrink-0 rounded bg-foreground/10 px-1.5 text-[10px] font-medium">Main</span>
                            )}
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
                          className="size-8 shrink-0 text-muted-foreground hover:text-foreground"
                          disabled={busy}
                          onClick={() => setPendingRotate(key)}
                          aria-label={`Rotate ${key.name}`}
                          title="Rotate"
                        >
                          <RotateCw className="size-3.5" />
                        </Button>
                        {/* The main key is never revoked, so there is always a way in. */}
                        {!key.primary && (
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
                        )}
                      </li>
                    );
                  })}
                </ul>
              </>
            )}
          </Card>
        </Section>

        {/* A second factor over this browser, not a credential: it never
            applies to bearer-token API calls, so webhook senders keep working. */}
        <Section title="Web UI PIN">
          <Card>
            <ToggleRow
              icon={Lock}
              title="Require PIN"
              detail="Locks after 30 minutes idle"
              checked={!!status?.pinRequired}
              disabled={busy || status === null}
              onCheckedChange={(on) => (on ? setPinOpen(true) : setConfirmClearPin(true))}
            >
              {status?.pinRequired && (
                <Button variant="outline" size="sm" className="h-8" disabled={busy} onClick={() => setPinOpen(true)}>
                  Change PIN
                </Button>
              )}
            </ToggleRow>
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

      <Danger
        open={confirmClearPin}
        onOpenChange={setConfirmClearPin}
        title="Turn off the PIN?"
        points={['The web UI stops locking when idle.', 'Anyone at a signed-in browser gets straight in.']}
        cancel="Keep it on"
        action="Turn off PIN"
        onConfirm={() => void run(clearPin, 'PIN turned off').then(() => setConfirmClearPin(false))}
      />

      <Danger
        open={pendingRevoke !== null}
        onOpenChange={(next) => !next && setPendingRevoke(null)}
        title={`Revoke “${pendingRevoke?.name ?? ''}”?`}
        points={[
          'Anything using it stops working immediately.',
          ...(pendingRevoke?.id === currentKeyId ? ['This browser is signed in with it and will be signed out.'] : []),
        ]}
        cancel="Keep it"
        action="Revoke key"
        onConfirm={() => {
          const key = pendingRevoke;
          if (key) void run(() => revokeKey(key.id), `Key "${key.name}" revoked`).then(() => setPendingRevoke(null));
        }}
      />

      <Danger
        open={pendingRotate !== null}
        onOpenChange={(next) => !next && setPendingRotate(null)}
        title={`Rotate “${pendingRotate?.name ?? ''}”?`}
        points={[
          'It gets a new value. The current one stops working right away.',
          'Update anything that uses it, like scripts and webhook senders.',
          ...(pendingRotate?.id === currentKeyId ? ['This browser stays signed in.'] : []),
        ]}
        cancel="Cancel"
        action="Rotate key"
        onConfirm={() => {
          const key = pendingRotate;
          if (!key) return;
          void run(async () => setRevealed(await rotateKey(key.id))).then(() => setPendingRotate(null));
        }}
      />

      <RevealKeyDialog fresh={revealed} onClose={() => setRevealed(null)} />

    </Page>
  );
}

/** A section: heading on top, content below. */
function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3 py-8 first:pt-2">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return <div className="overflow-hidden rounded-lg border border-border bg-card">{children}</div>;
}

function CardHead({ title, action }: { title: string; action: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 border-y border-border bg-muted/30 px-4 py-2.5">
      <span className="text-xs text-muted-foreground">{title}</span>
      {action}
    </div>
  );
}

/** A setting with a switch: icon, title, one line of detail, optional extras. */
function ToggleRow({
  icon: Icon,
  title,
  detail,
  warn = false,
  checked,
  disabled,
  onCheckedChange,
  children,
}: {
  icon: React.ComponentType<{ className?: string }>;
  title: string;
  detail: React.ReactNode;
  /** Off in a way that leaves the router open: tint the detail. */
  warn?: boolean;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 px-4 py-3.5 max-sm:flex-wrap">
      <span
        className={cn(
          'flex size-8 shrink-0 items-center justify-center rounded-md',
          checked ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground',
        )}
      >
        <Icon className="size-3.5" />
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium">{title}</p>
        <p className={cn('text-[11px]', warn ? 'text-signal-error' : 'text-muted-foreground')}>{detail}</p>
      </div>
      {children}
      <Switch
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={title}
        className="shrink-0"
      />
    </div>
  );
}

/** Confirmation for something that weakens security or can't be undone. */
function Danger({
  open,
  onOpenChange,
  title,
  points,
  cancel,
  action,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  points: string[];
  cancel: string;
  action: string;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent className="sm:max-w-md">
        <AlertDialogHeader className="gap-3">
          <div className="flex items-center gap-3">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive ring-1 ring-destructive/20">
              <TriangleAlert className="size-5" />
            </span>
            <AlertDialogTitle>{title}</AlertDialogTitle>
          </div>
          <AlertDialogDescription asChild>
            <ul className="w-full space-y-1.5 rounded-md border border-destructive/20 bg-destructive/5 px-3 py-2.5 text-sm text-foreground">
              {points.map((p) => (
                <li key={p} className="flex gap-2">
                  <span aria-hidden className="mt-2 size-1 shrink-0 rounded-full bg-destructive" />
                  <span>{p}</span>
                </li>
              ))}
            </ul>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel autoFocus>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} className={destructive}>
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** Name and scope, then the one-time reveal in the same dialog. */
/** Shows a rotated key's new value once, copying it straight away. */
function RevealKeyDialog({
  fresh,
  onClose,
}: {
  fresh: { token: string; key: ApiKey } | null;
  onClose: () => void;
}) {
  const [copied, setCopied] = useState(false);

  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success('Key copied');
    } catch {
      document.querySelector<HTMLInputElement>('#rotated-token')?.select();
      toast.info('Press Ctrl/Cmd+C to copy the selected key');
    }
  }

  useEffect(() => {
    setCopied(false);
    if (fresh) void copy(fresh.token);
  }, [fresh]);

  return (
    <Dialog open={fresh !== null} onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>New value for “{fresh?.key.name}”</DialogTitle>
          <DialogDescription>Copied. It won&rsquo;t be shown again.</DialogDescription>
        </DialogHeader>
        <div className="flex gap-2">
          <Input
            id="rotated-token"
            readOnly
            value={fresh?.token ?? ''}
            autoFocus
            onFocus={(e) => e.currentTarget.select()}
            className="font-mono text-xs"
          />
          <Button
            variant="outline"
            size="icon"
            onClick={() => fresh && void copy(fresh.token)}
            className="shrink-0"
            aria-label="Copy key"
          >
            {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
          </Button>
        </div>
        <DialogFooter>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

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

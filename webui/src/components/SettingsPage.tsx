import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, Check, Copy, KeyRound, Loader2, Trash2 } from 'lucide-react';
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
import { useLinkProps } from '@/lib/router';

/**
 * API key management, at `/settings`.
 *
 * Was a dialog; a key table plus a create form plus the reveal outgrew it, and
 * per-key detail will only grow. Rendered in AppShell's main slot rather than
 * as its own layout, so the topbar and rail stay put and there is one chassis
 * rather than two.
 *
 * A created key's plaintext exists in this component and nowhere else: the
 * server keeps only a hash and returns the secret exactly once. So the reveal
 * is one-shot by construction, and there is no "show key" control to add later
 * — the router genuinely cannot answer that.
 */

const SCOPE_COPY: Record<KeyScope, string> = {
  admin: 'Full access — sessions, terminal, filesystem, keys.',
  webhook: 'Can only post events to a session. No terminal, no session list.',
};

export function SettingsPage({
  onAuthChanged,
}: {
  /** Lets the shell re-evaluate whether a Sign-out control should exist. */
  onAuthChanged: (status: AuthStatus) => void;
}) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [keys, setKeys] = useState<ApiKey[]>([]);
  const [currentKeyId, setCurrentKeyId] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [scope, setScope] = useState<KeyScope>('admin');
  const [fresh, setFresh] = useState<{ token: string; key: ApiKey } | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [pendingRevoke, setPendingRevoke] = useState<ApiKey | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [pinValue, setPinValue] = useState('');
  const [confirmClearPin, setConfirmClearPin] = useState(false);
  const backLink = useLinkProps('/');

  /**
   * Held in a ref so `refresh` has a STABLE identity.
   *
   * Without this the load effect depends on a callback whose identity changes
   * on every parent render (App passes an inline lambda), so it re-fires
   * mid-flow and wipes `fresh` — the one-shot key reveal — *immediately after
   * creating a key*. Observed live: the key was created and its value was gone
   * before it could be copied, which for a secret shown exactly once means it
   * is simply lost.
   *
   * Same bug class as the old innerHTML rebuilds that ate the composer's text.
   * Keeping the ref makes this component immune to how the caller memoises.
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

  async function copy(token: string) {
    try {
      await navigator.clipboard.writeText(token);
      setCopied(true);
      toast.success('Key copied');
    } catch {
      // Clipboard API is unavailable outside secure contexts — the field is
      // already selected, so Ctrl/Cmd+C still works.
      document.querySelector<HTMLInputElement>('#fresh-token')?.select();
      toast.info('Press Ctrl/Cmd+C to copy the selected key');
    }
  }

  async function onCreate(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const created = await createKey(name, scope);
      setFresh(created);
      setCopied(false);
      setName('');
      // Copy immediately: this is the only moment the value exists, and making
      // the operator reach for it is how it gets lost.
      await copy(created.token);
      await refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onRevoke(key: ApiKey) {
    setBusy(true);
    try {
      await revokeKey(key.id);
      if (fresh?.key.id === key.id) setFresh(null);
      toast.success(`Key "${key.name}" revoked`);
      await refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
      setPendingRevoke(null);
    }
  }

  async function onClearAll() {
    setBusy(true);
    try {
      await clearToken();
      setFresh(null);
      toast.success('Authentication turned off');
      await refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
      setConfirmClear(false);
    }
  }

  const envManaged = status?.source === 'env';
  const adminCount = keys.filter((k) => k.scope === 'admin').length;

  async function onSetPin(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!/^\d{6}$/.test(pinValue)) {
      toast.error('PIN must be exactly 6 digits');
      return;
    }
    setBusy(true);
    try {
      await setPin(pinValue);
      setPinValue('');
      toast.success('PIN set');
      await refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onClearPin() {
    setBusy(true);
    try {
      await clearPin();
      toast.success('PIN removed');
      await refresh();
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
      setConfirmClearPin(false);
    }
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8">
      {/* A real anchor, so middle-click and ctrl-click still open a tab. */}
      <a
        {...backLink}
        className="mb-6 inline-flex items-center gap-1.5 text-xs text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-3.5" />
        Sessions
      </a>

      <header className="mb-6">
        <h1 className="text-lg font-medium tracking-tight">Access keys</h1>
        <p className="mt-1 font-sans text-sm leading-relaxed text-muted-foreground">
          Every request, the web UI and the terminal socket must present one of these.
        </p>
      </header>

      {envManaged ? (
        <p className="font-sans text-sm leading-relaxed text-muted-foreground">
          Access is controlled by <span className="font-mono">ROUTER_AUTH_TOKEN</span> /{' '}
          <span className="font-mono">--auth-token</span>. Change it where it is configured — this
          router will not override a credential its deployment chose.
        </p>
      ) : (
        <div className="space-y-8">
          {/* The one and only time a key's value is visible. */}
          {fresh && (
            <section className="space-y-2 rounded-md border border-border p-4">
              <p className="label-eyebrow text-muted-foreground">Copy “{fresh.key.name}” now</p>
              <div className="flex gap-2 max-sm:flex-col">
                <Input
                  id="fresh-token"
                  readOnly
                  value={fresh.token}
                  autoFocus
                  onFocus={(e) => e.currentTarget.select()}
                  className="text-xs"
                />
                <Button
                  variant="outline"
                  onClick={() => void copy(fresh.token)}
                  className="shrink-0 gap-1.5"
                >
                  {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </Button>
              </div>
              <p className="font-sans text-xs leading-relaxed text-muted-foreground">
                Copied to your clipboard. This is the only time it is shown — the router stores a
                hash, not the key.
              </p>
            </section>
          )}

          {status?.required && (
            <section className="space-y-2">
              <h2 className="label-eyebrow text-muted-foreground">
                {keys.length} key{keys.length === 1 ? '' : 's'}
              </h2>
              <ul className="divide-y divide-border rounded-md border border-border">
                {keys.map((key) => {
                  const isCurrent = key.id === currentKeyId;
                  const isLastAdmin = key.scope === 'admin' && adminCount === 1;
                  return (
                    <li key={key.id} className="flex items-center gap-3 px-4 py-3">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm">{key.name}</span>
                          {isCurrent && (
                            <span className="shrink-0 rounded border border-border px-1 text-[10px] uppercase tracking-wider text-muted-foreground">
                              this browser
                            </span>
                          )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                          <span>{key.scope}</span>
                          <span aria-hidden>·</span>
                          <span>asr_{key.id}…</span>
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
                        className="size-9 shrink-0 text-muted-foreground"
                        disabled={busy || isLastAdmin}
                        onClick={() => setPendingRevoke(key)}
                        aria-label={
                          isLastAdmin
                            ? `Cannot revoke ${key.name} — it is the last admin key`
                            : `Revoke ${key.name}`
                        }
                        title={
                          isLastAdmin
                            ? 'The last admin key cannot be revoked — create another first.'
                            : undefined
                        }
                      >
                        <Trash2 className="size-3.5" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}

          <section>
            <form onSubmit={onCreate} className="space-y-3">
              <h2 className="label-eyebrow text-muted-foreground">
                {status?.required ? 'New key' : 'Create the first key'}
              </h2>
              {!status?.required && (
                <p className="font-sans text-sm leading-relaxed text-muted-foreground">
                  Nothing is set, so anything on this machine can spawn agents, browse the
                  filesystem and drive a live terminal. A key is required before binding a
                  non-loopback address.
                </p>
              )}
              <div className="flex gap-3 max-sm:flex-col">
                <div className="min-w-0 flex-1 space-y-1.5">
                  <Label htmlFor="key-name">Name</Label>
                  <Input
                    id="key-name"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder="github-actions"
                    maxLength={80}
                  />
                </div>
                <div className="space-y-1.5 sm:w-48">
                  <Label htmlFor="key-scope">Scope</Label>
                  <Select value={scope} onValueChange={(v) => setScope(v as KeyScope)}>
                    <SelectTrigger id="key-scope" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="admin">admin</SelectItem>
                      <SelectItem value="webhook">webhook</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <p className="font-sans text-xs leading-relaxed text-muted-foreground">
                {SCOPE_COPY[scope]}
              </p>
              {/* Stacked below sm, primary action first: side by side at 320px
                  the two labels do not fit and "Create key" gets clipped —
                  the page itself does not scroll sideways, so this is invisible
                  to a scrollWidth check and only shows up on screen. */}
              <div className="flex items-center justify-between gap-3 pt-1 max-sm:flex-col-reverse max-sm:items-stretch">
                {status?.required ? (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setConfirmClear(true)}
                    disabled={busy}
                    className="text-muted-foreground"
                  >
                    Turn off authentication
                  </Button>
                ) : (
                  <span className="max-sm:hidden" />
                )}
                <Button type="submit" disabled={busy} className="gap-1.5">
                  {busy ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <KeyRound className="size-3.5" />
                  )}
                  Create key
                </Button>
              </div>
            </form>
          </section>
        </div>
      )}

      {/* The PIN is separate from keys on purpose: it is a second factor over
          this browser, not a credential. It applies to the UI and the terminal,
          never to bearer-token API calls — so switching it on cannot break the
          webhook senders that are the router's actual job. */}
      <section className="mt-8 space-y-3 border-t border-border pt-8">
        <h2 className="label-eyebrow text-muted-foreground">Web UI PIN</h2>
        <p className="font-sans text-sm leading-relaxed text-muted-foreground">
          {status?.pinRequired
            ? 'This browser re-locks after 30 minutes of inactivity. Agents keep running and webhooks keep being delivered while locked.'
            : 'A 6-digit PIN over the web UI and terminal, on top of your key. It re-locks after 30 minutes idle, so an unattended browser is not permanent access. It never applies to API calls made with a bearer token.'}
        </p>
        <form onSubmit={onSetPin} className="flex items-end gap-3 max-sm:flex-col max-sm:items-stretch">
          <div className="space-y-1.5 sm:w-48">
            <Label htmlFor="pin-value">{status?.pinRequired ? 'New PIN' : 'PIN'}</Label>
            <Input
              id="pin-value"
              value={pinValue}
              onChange={(e) => setPinValue(e.target.value.replace(/\D/g, '').slice(0, 6))}
              inputMode="numeric"
              autoComplete="off"
              type="password"
              placeholder="6 digits"
              className="tracking-[0.3em]"
            />
          </div>
          <div className="flex gap-2 max-sm:flex-col-reverse">
            {status?.pinRequired && (
              <Button
                type="button"
                variant="ghost"
                className="text-muted-foreground"
                disabled={busy}
                onClick={() => setConfirmClearPin(true)}
              >
                Remove PIN
              </Button>
            )}
            <Button type="submit" variant="outline" disabled={busy || pinValue.length !== 6}>
              {status?.pinRequired ? 'Change PIN' : 'Set PIN'}
            </Button>
          </div>
        </form>
        {status?.pinRequired && (
          <p className="font-sans text-xs leading-relaxed text-muted-foreground">
            Changing it signs every other unlocked browser out. If you are ever locked out by too
            many wrong attempts, an admin key sent as a bearer token clears the limit.
          </p>
        )}
      </section>

      <AlertDialog open={confirmClearPin} onOpenChange={setConfirmClearPin}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the web UI PIN?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              The UI and terminal will stop re-locking on idle. Anyone holding this browser's access
              key gets straight in, for as long as that key is valid.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the PIN</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void onClearPin()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Remove PIN
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={pendingRevoke !== null}
        onOpenChange={(next) => !next && setPendingRevoke(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Revoke “{pendingRevoke?.name}”?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              {pendingRevoke?.id === currentKeyId
                ? 'This is the key this browser is signed in with — you will be signed out immediately. Other keys keep working.'
                : 'Anything using this key stops working immediately. Every other key is unaffected.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingRevoke && void onRevoke(pendingRevoke)}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Revoke
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off authentication?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              Every key is deleted and every request is accepted without a credential — including
              spawning agents, browsing the filesystem and attaching a terminal. Only do this on a
              machine you are the sole user of.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it on</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void onClearAll()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Turn off
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

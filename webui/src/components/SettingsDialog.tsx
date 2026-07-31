import { useEffect, useState } from 'react';
import { Check, Copy, KeyRound, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { authStatus, clearToken, rotateToken } from '@/api';
import type { AuthStatus } from '@/api';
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
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

/**
 * Operator-token management.
 *
 * The plaintext token exists in this component and nowhere else: the server
 * keeps only a hash and returns the secret exactly once, from the rotate call.
 * So the reveal is deliberately one-shot — closing the dialog drops it, and
 * there is no "show current token" control to add later, because the router
 * genuinely cannot answer that.
 */
export function SettingsDialog({
  open,
  onClose,
  onAuthChanged,
}: {
  open: boolean;
  onClose: () => void;
  /** Lets the shell re-evaluate whether a Sign-out control should exist. */
  onAuthChanged: (status: AuthStatus) => void;
}) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  // Re-read on every open rather than trusting a cached value: the token may
  // have been changed from another tab, or from the CLI on a restart.
  useEffect(() => {
    if (!open) return;
    setFreshToken(null);
    setCopied(false);
    authStatus().then(setStatus, () => setStatus(null));
  }, [open]);

  async function applyRotate() {
    setBusy(true);
    try {
      const result = await rotateToken();
      setFreshToken(result.token);
      setCopied(false);
      const next = await authStatus();
      setStatus(next);
      onAuthChanged(next);
      toast.success(result.rotated ? 'Token rotated' : 'Token created');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function applyClear() {
    setBusy(true);
    try {
      await clearToken();
      setFreshToken(null);
      const next = await authStatus();
      setStatus(next);
      onAuthChanged(next);
      toast.success('Authentication turned off');
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!freshToken) return;
    try {
      await navigator.clipboard.writeText(freshToken);
      setCopied(true);
      toast.success('Token copied');
    } catch {
      // Clipboard API is unavailable outside secure contexts — select the
      // field so it can still be copied by hand.
      document.querySelector<HTMLInputElement>('#fresh-token')?.select();
      toast.info('Press Ctrl/Cmd+C to copy the selected token');
    }
  }

  const envManaged = status?.source === 'env';

  return (
    <>
      <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Settings</DialogTitle>
            <DialogDescription className="font-sans">
              The access token every request, the web UI and the terminal socket must present.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="space-y-1.5">
              <p className="label-eyebrow text-muted-foreground">Access token</p>
              <p className="font-sans text-sm leading-relaxed text-muted-foreground">
                {status === null
                  ? 'Checking…'
                  : envManaged
                    ? 'Set by ROUTER_AUTH_TOKEN / --auth-token. Change it where it is configured — this router will not override a token its deployment chose.'
                    : status.required
                      ? `Active since ${new Date(status.createdAt ?? '').toLocaleString()}. Rotating invalidates it everywhere: every browser, every CI webhook sender, every terminal.`
                      : 'No token is set, so anything on this machine can spawn agents, browse the filesystem and drive a live terminal. Generating one is required before binding a non-loopback address.'}
              </p>
            </div>

            {/* The one and only time the plaintext is visible. */}
            {freshToken && (
              <div className="space-y-1.5 rounded-md border border-border p-3">
                <p className="label-eyebrow text-muted-foreground">Copy it now</p>
                <div className="flex gap-2">
                  <Input id="fresh-token" readOnly value={freshToken} className="text-xs" />
                  <Button variant="outline" size="icon" onClick={copy} aria-label="Copy token">
                    {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                  </Button>
                </div>
                <p className="font-sans text-xs leading-relaxed text-muted-foreground">
                  This is the only time it is shown — the router stores a hash, not the token. Your
                  own session has already been updated; other clients need the new value.
                </p>
              </div>
            )}
          </div>

          <DialogFooter className="gap-2 sm:justify-between">
            {status?.canRotate && status.required ? (
              <Button
                variant="ghost"
                onClick={() => setConfirmClear(true)}
                disabled={busy}
                className="text-muted-foreground"
              >
                Turn off
              </Button>
            ) : (
              <span />
            )}
            <Button
              onClick={() => (status?.required ? setConfirmRotate(true) : void applyRotate())}
              disabled={busy || !status?.canRotate}
              className="gap-1.5"
            >
              {busy ? <Loader2 className="size-3.5 animate-spin" /> : <KeyRound className="size-3.5" />}
              {status?.required ? 'Rotate token' : 'Generate token'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Rotation is destructive to every other client, so it gets the same
          guard as deleting a session — and the confirm says what breaks. */}
      <AlertDialog open={confirmRotate} onOpenChange={setConfirmRotate}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Rotate the access token?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              The current token stops working immediately. Anything holding it — other browsers,
              CI or monitoring senders posting to <span className="font-mono">/webhooks</span>, open
              terminals — is locked out until you give it the new one. This browser stays signed in.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep current token</AlertDialogCancel>
            <AlertDialogAction onClick={() => void applyRotate()}>Rotate token</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmClear} onOpenChange={setConfirmClear}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Turn off authentication?</AlertDialogTitle>
            <AlertDialogDescription className="font-sans">
              Every request to this router will be accepted without a credential — including
              spawning agents, browsing the filesystem and attaching a terminal. Only do this on a
              machine you are the sole user of.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it on</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => void applyClear()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              Turn off
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

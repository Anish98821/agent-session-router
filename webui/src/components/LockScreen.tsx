import { useEffect, useRef, useState } from 'react';
import { Loader2, Lock } from 'lucide-react';
import { unlockWithPin } from '@/api';
import { BrandMark } from '@/components/Brand';
import { Button } from '@/components/ui/button';

/**
 * The PIN lock over the whole UI.
 *
 * A second factor on top of the access key, not a replacement: six digits is
 * only ~20 bits, so this is here for the thing a bearer token cannot do —
 * a key sits in a cookie forever, and this re-locks on idle.
 *
 * Rendered as a full overlay rather than a route, because the lock can appear
 * on any background poll tick and must not lose whatever the operator was
 * looking at.
 */
export function LockScreen({ onUnlocked }: { onUnlocked: () => void }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retryAfter, setRetryAfter] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Countdown while locked out, so the wait is visible rather than a dead form.
  useEffect(() => {
    if (retryAfter <= 0) return;
    const id = setInterval(() => setRetryAfter((s) => Math.max(0, s - 1)), 1000);
    return () => clearInterval(id);
  }, [retryAfter]);

  async function submit(value: string) {
    if (busy || retryAfter > 0) return;
    setBusy(true);
    setError(null);
    try {
      const result = await unlockWithPin(value);
      if (result.ok) {
        onUnlocked();
        return;
      }
      if (result.retryAfterSeconds) setRetryAfter(result.retryAfterSeconds);
      setError(result.error ?? 'Incorrect PIN');
      setPin('');
      inputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  }

  function onChange(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    setPin(digits);
    setError(null);
    // Submitting on the sixth digit is the whole ergonomic point of a fixed
    // length — reaching for Enter after typing six digits is friction.
    if (digits.length === 6) void submit(digits);
  }

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-background p-4">
      <div className="w-full max-w-xs space-y-5 text-center">
        <div className="space-y-1.5">
          {/* The mark, then the padlock. This screen covers the whole app, so
              without it the operator's only clue about what is asking for a PIN
              is the wording. */}
          <BrandMark className="mx-auto size-9" />
          <Lock className="mx-auto size-5 text-muted-foreground" aria-hidden />
          <h1 className="label-eyebrow text-muted-foreground">Locked</h1>
          <p className="font-sans text-sm leading-relaxed text-muted-foreground">
            Enter your PIN to unlock this browser. Sessions keep running.
          </p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit(pin);
          }}
          className="space-y-3"
        >
          <input
            ref={inputRef}
            value={pin}
            onChange={(e) => onChange(e.target.value)}
            // A phone must offer digits, and a PIN must not land in a password
            // manager's autofill or the browser's value history.
            inputMode="numeric"
            autoComplete="one-time-code"
            type="password"
            maxLength={6}
            disabled={busy || retryAfter > 0}
            aria-label="PIN"
            className="w-full rounded-md border border-border bg-transparent px-3 py-3 text-center text-2xl tracking-[0.5em] outline-none focus-visible:border-ring disabled:opacity-50"
          />

          <p className="min-h-5 text-xs text-signal-error" role="alert">
            {retryAfter > 0 ? `Too many attempts. Try again in ${retryAfter}s.` : (error ?? '')}
          </p>

          <Button type="submit" disabled={busy || pin.length !== 6 || retryAfter > 0} className="w-full gap-1.5">
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            Unlock
          </Button>
        </form>

        <p className="font-sans text-xs leading-relaxed text-muted-foreground">
          Locked out? An admin key presented as a bearer token clears the limit.
        </p>
      </div>
    </div>
  );
}

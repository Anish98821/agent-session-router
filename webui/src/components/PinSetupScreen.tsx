import { useEffect, useRef, useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { setPin } from '@/api';
import { BrandLockup } from '@/components/Brand';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';

/**
 * Offered once per browser, right after a fresh sign-in, when no PIN is set.
 * A full page in the same shape as the sign-in form and the lock screen, so
 * the three read as one flow. Skipping is the caller's to remember.
 */
export function PinSetupScreen({ onDone, onSkip }: { onDone: () => void; onSkip: () => void }) {
  const [pin, setPinValue] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  const againRef = useRef<HTMLInputElement>(null);
  const mismatch = again.length === 6 && pin !== again;

  useEffect(() => {
    firstRef.current?.focus();
  }, []);

  const digits = (v: string) => v.replace(/\D/g, '').slice(0, 6);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || pin.length !== 6 || pin !== again) return;
    setBusy(true);
    setError(null);
    try {
      await setPin(pin);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const field = 'h-14 text-center text-2xl tracking-[0.5em] md:text-2xl';

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-background p-4">
      <div className="w-full max-w-xs space-y-5 text-center">
        <div className="space-y-1.5">
          <BrandLockup className="mx-auto mb-4 w-[200px]" />
          <KeyRound className="mx-auto size-5 text-muted-foreground" aria-hidden />
          <h1 className="label-eyebrow text-muted-foreground">Set a PIN</h1>
        </div>

        <form onSubmit={submit} className="space-y-3">
          <Input
            ref={firstRef}
            value={pin}
            onChange={(e) => {
              const v = digits(e.target.value);
              setPinValue(v);
              setError(null);
              // Six digits typed: move on to the confirmation, like the lock
              // screen submits on the sixth digit.
              if (v.length === 6) againRef.current?.focus();
            }}
            inputMode="numeric"
            autoComplete="off"
            type="password"
            maxLength={6}
            disabled={busy}
            aria-label="PIN"
            placeholder="PIN"
            className={`${field} placeholder:tracking-normal placeholder:text-base`}
          />
          <Input
            ref={againRef}
            value={again}
            onChange={(e) => {
              setAgain(digits(e.target.value));
              setError(null);
            }}
            inputMode="numeric"
            autoComplete="off"
            type="password"
            maxLength={6}
            disabled={busy}
            aria-label="Confirm PIN"
            aria-invalid={mismatch || undefined}
            placeholder="Confirm"
            className={`${field} placeholder:tracking-normal placeholder:text-base`}
          />

          <p className="min-h-5 text-xs text-signal-error" role="alert">
            {mismatch ? "PINs don't match" : (error ?? '')}
          </p>

          <Button type="submit" disabled={busy || pin.length !== 6 || pin !== again} className="w-full gap-1.5">
            {busy && <Loader2 className="size-3.5 animate-spin" />}
            Set PIN
          </Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={onSkip} className="w-full">
            Not now
          </Button>
        </form>
      </div>
    </div>
  );
}

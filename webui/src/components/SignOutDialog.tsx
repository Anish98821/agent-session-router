import { Lock, LogOut } from 'lucide-react';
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
import { lockUi, logout } from '@/api';

/** Confirms the footer's sign-out control. With a PIN set it offers the lighter
 * option first: lock this browser (PIN gets you back) versus dropping the key
 * cookie (key needed to get back). Without a PIN there is nothing to lock to,
 * so it is a plain confirm. */
export function SignOutDialog({
  open,
  onOpenChange,
  pinRequired,
  onLocked,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  pinRequired: boolean;
  onLocked: () => void;
}) {
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{pinRequired ? 'Lock or sign out?' : 'Sign out?'}</AlertDialogTitle>
          <AlertDialogDescription className="font-sans">
            {pinRequired
              ? 'Lock needs your PIN to return. Sign out needs your key.'
              : 'You will need your key to sign back in.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          {pinRequired && (
            <AlertDialogAction
              className="bg-secondary text-secondary-foreground hover:bg-secondary/80"
              onClick={() => {
                void lockUi().then(onLocked);
              }}
            >
              <Lock className="size-4" />
              Lock
            </AlertDialogAction>
          )}
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => void logout()}
          >
            <LogOut className="size-4" />
            Sign out
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

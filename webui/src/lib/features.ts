import { useEffect, useState } from 'react';
import { api } from '@/api';

/** Shelved features the router has switched on (GET /features). Fetched once
 * per page load; everything defaults to off, so a router without the route —
 * or a failed fetch — hides them rather than showing dead controls. */
export interface Features {
  clusters: boolean;
  /** Where a new session starts when nothing else suggests a folder. */
  defaultWorkDir: string | null;
}

const OFF: Features = { clusters: false, defaultWorkDir: null };
let pending: Promise<Features> | undefined;

function loadFeatures(): Promise<Features> {
  pending ??= api<Partial<Features>>('/features').then(
    (f) => ({ ...OFF, ...f }),
    () => {
      // Not cached: the usual cause is "not signed in yet", and the next mount
      // (after sign-in or unlock) should try again.
      pending = undefined;
      return OFF;
    },
  );
  return pending;
}

export function useFeatures(): Features {
  const [features, setFeatures] = useState<Features>(OFF);
  useEffect(() => {
    let live = true;
    void loadFeatures().then((f) => live && setFeatures(f));
    return () => {
      live = false;
    };
  }, []);
  return features;
}

import { createContext, use, useSyncExternalStore, type ReactNode } from 'react';
import type { Phase, Session } from './session';

const Ctx = createContext<Session | null>(null);

export function SessionProvider({ session, children }: { session: Session; children: ReactNode }) {
  return <Ctx value={session}>{children}</Ctx>;
}

export function useSession(): Session {
  const s = use(Ctx);
  if (!s) throw new Error('useSession outside SessionProvider');
  return s;
}

export function usePhase(): Phase {
  const s = useSession();
  return useSyncExternalStore(s.subscribe, s.getPhase);
}

/** For screens rendered only while unlocked. */
export function useUnlocked() {
  const phase = usePhase();
  if (phase.name !== 'unlocked') throw new Error('Screen rendered while the vault is locked');
  return phase;
}

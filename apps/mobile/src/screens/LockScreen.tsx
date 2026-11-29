import { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from '../app/SessionContext';
import { PinPad } from '../components/PinPad';
import { Banner, Button } from '../components/ui';
import { useI18n, type MessageKey } from '../i18n/i18n';
import type { VaultStatus } from '../security/vault';

export function formatWait(ms: number, t: (k: MessageKey, v?: Record<string, string | number>) => string): string {
  const total = Math.ceil(ms / 1000);
  if (total < 60) return t('time.seconds', { n: total });
  return t('time.minutes', { m: Math.floor(total / 60), s: total % 60 });
}

export function LockScreen({ status }: { status: VaultStatus }) {
  const { t } = useI18n();
  const session = useSession();
  const [message, setMessage] = useState<{ tone: 'danger' | 'warn'; text: string } | null>(null);
  const [lockedUntil, setLockedUntil] = useState(status.lockedForMs > 0 ? Date.now() + status.lockedForMs : 0);
  const [now, setNow] = useState(Date.now());
  const [resetKey, setResetKey] = useState(0);
  const [shake, setShake] = useState(false);
  const [busy, setBusy] = useState(false);
  const autoPrompted = useRef(false);

  const waitMs = Math.max(0, lockedUntil - now);

  useEffect(() => {
    if (waitMs <= 0) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [waitMs]);

  const tryBiometric = useCallback(async () => {
    setBusy(true);
    const r = await session.unlockWithBiometric(session.biometricPrompt(t('lock.biometricPrompt'), t('lock.biometricCancel')));
    setBusy(false);
    if (r.ok) return;
    if (r.reason === 'INVALIDATED') setMessage({ tone: 'warn', text: t('lock.biometricChanged') });
    else if (r.reason === 'LOCKED_OUT') setMessage({ tone: 'warn', text: t('lock.biometricLockedOut') });
  }, [session, t]);

  useEffect(() => {
    if (status.biometricEnabled && !autoPrompted.current && waitMs === 0) {
      autoPrompted.current = true;
      void tryBiometric();
    }
  }, [status.biometricEnabled, tryBiometric, waitMs]);

  const onComplete = async (pin: string) => {
    setBusy(true);
    const r = await session.unlockWithPin(pin);
    setBusy(false);
    if (r.ok) return;
    setResetKey((k) => k + 1);
    setShake(true);
    setTimeout(() => setShake(false), 450);
    if (r.reason === 'WRONG_PIN') {
      setMessage({ tone: 'danger', text: t('lock.wrong', { n: r.attemptsBeforeDelay }) });
    } else if (r.reason === 'LOCKED') {
      setLockedUntil(Date.now() + r.ms);
      setNow(Date.now());
      setMessage(
        r.attemptsBeforeWipe <= 5 ? { tone: 'danger', text: t('lock.wipeWarning', { n: r.attemptsBeforeWipe }) } : null,
      );
    }
  };

  const identity = session.identity;
  return (
    <>
      <div className="text-center">
        <h1 className="text-2xl font-bold">{t('lock.title')}</h1>
        {identity ? (
          <p className="mt-1 text-muted">{t('lock.subtitle', { name: identity.displayName, org: identity.orgName })}</p>
        ) : null}
      </div>
      <PinPad onComplete={(p) => void onComplete(p)} disabled={busy || waitMs > 0} resetKey={resetKey} shake={shake} />
      {waitMs > 0 ? <Banner tone="warn">{t('lock.locked', { time: formatWait(waitMs, t) })}</Banner> : null}
      {message ? <Banner tone={message.tone}>{message.text}</Banner> : null}
      {status.biometricEnabled ? (
        <Button variant="ghost" onClick={() => void tryBiometric()} disabled={busy || waitMs > 0}>
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
            <path d="M12 11v3m-4-5a4 4 0 0 1 8 0v5a8 8 0 0 1-1 4M8 11v3a8 8 0 0 0 1.5 4.7M4.5 15A12 12 0 0 1 4 11a8 8 0 0 1 14-5.3M20 11a12 12 0 0 1-.6 4" />
          </svg>
          {t('lock.useBiometric')}
        </Button>
      ) : null}
    </>
  );
}

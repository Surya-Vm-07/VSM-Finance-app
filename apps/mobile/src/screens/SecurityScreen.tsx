import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSession, useUnlocked } from '../app/SessionContext';
import { PinPad } from '../components/PinPad';
import { Banner, Button, Card, Toggle } from '../components/ui';
import { useI18n } from '../i18n/i18n';
import { isWeakPin } from '../security/lockoutPolicy';
import { formatWait } from './LockScreen';
import type { PinUnlockResult } from '../security/vault';
import type { SyncReport } from '../sync/syncManager';

type Flow =
  | { kind: 'none' }
  | { kind: 'bio'; enable: boolean }
  | { kind: 'pin'; step: 'current' | 'new' | 'confirm'; current?: string; next?: string };

function Row({ label, value, tone }: { label: string; value: string; tone?: 'ok' | 'warn' }) {
  return (
    <div className="flex min-h-touch flex-col justify-center border-b border-line py-2 last:border-0 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <dt className="text-muted">{label}</dt>
      <dd className={`font-medium ${tone === 'ok' ? 'text-ok' : tone === 'warn' ? 'text-warn' : ''}`}>{value}</dd>
    </div>
  );
}

type T = ReturnType<typeof useI18n>['t'];

/** Wall-clock time of an instant in the org's zone, for status lines only. */
function clock(ms: number, lang: string): string {
  return new Intl.DateTimeFormat(lang === 'ta' ? 'ta-IN' : 'en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Kolkata',
  }).format(ms);
}

function syncLine(r: SyncReport, t: T, lang: string): { tone: 'ok' | 'info' | 'warn' | 'danger'; text: string } {
  const time = clock(Date.parse(r.finishedAt), lang);
  switch (r.outcome) {
    case 'OK':
      return { tone: 'ok', text: t('security.syncOk', { time, pushed: r.pushed + r.duplicates, pulled: r.pulled }) };
    case 'DEFERRED':
      return { tone: 'info', text: t('security.syncDeferred', { time: clock(r.nextAttemptAt ?? Date.now(), lang) }) };
    case 'OFFLINE':
      return { tone: 'warn', text: t('security.syncOffline', { time }) };
    case 'INTEGRITY':
      return { tone: 'danger', text: t('security.syncIntegrity') };
    case 'ERROR':
      return { tone: 'danger', text: t('security.syncError', { time, error: r.error ?? '' }) };
  }
}

function SyncCard() {
  const { t, lang } = useI18n();
  const session = useSession();
  const last = useQuery({ queryKey: ['sync', 'last'], queryFn: () => session.lastSyncReport() });
  const now = useMutation({ mutationFn: () => session.syncNow() });

  if (!session.syncEnabled) {
    return (
      <Card>
        <dl>
          <Row label={t('security.sync')} value={t('security.syncLocal')} />
        </dl>
      </Card>
    );
  }
  const r = last.data;
  const line = r ? syncLine(r, t, lang) : null;
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t('security.sync')}</h2>
      <Button onClick={() => now.mutate()} busy={now.isPending}>{t('security.syncNow')}</Button>
      {line ? <Banner tone={line.tone}>{line.text}</Banner> : <Banner tone="info">{t('security.syncNever')}</Banner>}
      {r && r.failed > 0 ? <Banner tone="danger">{t('security.syncFailed', { n: r.failed })}</Banner> : null}
    </Card>
  );
}

export function SecurityScreen() {
  const { t } = useI18n();
  const session = useSession();
  const { db, status } = useUnlocked();
  const qc = useQueryClient();
  const [flow, setFlow] = useState<Flow>({ kind: 'none' });
  const [flowMsg, setFlowMsg] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);

  const pending = useQuery({
    queryKey: ['outbox', 'pending'],
    queryFn: async () =>
      (await db.driver.get<{ n: number }>(`SELECT count(*) AS n FROM sync_outbox WHERE status <> 'DONE'`))?.n ?? 0,
  });

  const verify = useMutation({ mutationFn: () => db.ledger.verifyAll() });

  const identity = session.identity;
  const prompt = session.biometricPrompt(t('lock.biometricPrompt'), t('common.cancel'));

  const failed = (r: PinUnlockResult) => {
    setResetKey((k) => k + 1);
    if (r.ok) return;
    if (r.reason === 'WRONG_PIN') setFlowMsg(t('lock.wrong', { n: r.attemptsBeforeDelay }));
    else if (r.reason === 'LOCKED') setFlowMsg(t('lock.locked', { time: formatWait(r.ms, t) }));
  };

  const onPin = async (pin: string) => {
    setFlowMsg(null);
    if (flow.kind === 'bio') {
      const r = await session.setBiometric(pin, flow.enable, prompt);
      if (typeof r === 'boolean') setFlow({ kind: 'none' });
      else failed(r);
      return;
    }
    if (flow.kind !== 'pin') return;
    if (flow.step === 'current') {
      setFlow({ kind: 'pin', step: 'new', current: pin });
    } else if (flow.step === 'new') {
      if (isWeakPin(pin)) {
        setFlowMsg(t('pin.weak'));
      } else {
        setFlow({ ...flow, step: 'confirm', next: pin });
      }
    } else {
      if (pin !== flow.next) {
        setFlowMsg(t('pin.mismatch'));
        setFlow({ kind: 'pin', step: 'new', ...(flow.current ? { current: flow.current } : {}) });
      } else {
        const r = await session.changePin(flow.current ?? '', pin);
        if (r === true) {
          setFlow({ kind: 'none' });
          setNotice(t('security.changePinDone'));
        } else {
          failed(r);
          setFlow({ kind: 'pin', step: 'current' });
        }
      }
    }
    setResetKey((k) => k + 1);
  };

  const v = verify.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold">{t('security.title')}</h1>
        <Button variant="primary" onClick={() => void session.lock().then(() => qc.clear())}>
          {t('security.lockNow')}
        </Button>
      </div>

      {identity ? (
        <p className="text-muted">
          {t('security.signedInAs', {
            name: identity.displayName,
            role: t(`role.${identity.role}`),
            org: identity.orgName,
          })}
        </p>
      ) : null}
      {notice ? <Banner tone="ok">{notice}</Banner> : null}

      <Card>
        <dl>
          <Row
            label={t('security.encryption')}
            value={db.driver.encrypted ? t('security.encSqlcipher') : t('security.encNone')}
            tone={db.driver.encrypted ? 'ok' : 'warn'}
          />
          <Row
            label={t('security.keyStorage')}
            value={status.hardwareBacked ? t('security.keyHardware') : t('security.keySoftware')}
            tone={status.hardwareBacked ? 'ok' : 'warn'}
          />
          <Row label={t('security.autolock')} value={t('security.autolockValue')} />
          <Row label={t('security.schema')} value={t('security.schemaValue', { n: db.schemaVersion })} />
          <Row
            label={t('security.pending')}
            value={pending.data === undefined ? '…' : t('security.pendingValue', { n: pending.data })}
          />
        </dl>
      </Card>

      <Card className="flex flex-col gap-3">
        {status.biometric.strong ? (
          <Toggle
            checked={status.biometricEnabled}
            onChange={(enable) => {
              setFlowMsg(null);
              setFlow({ kind: 'bio', enable });
            }}
            label={t('security.biometric')}
          />
        ) : (
          <Row label={t('security.biometric')} value={t('security.biometricUnavailable')} />
        )}
        <Button onClick={() => { setFlowMsg(null); setNotice(null); setFlow({ kind: 'pin', step: 'current' }); }}>
          {t('security.changePin')}
        </Button>
        {flow.kind !== 'none' ? (
          <div className="flex flex-col items-center gap-3 border-t border-line pt-4">
            <p className="font-medium">
              {flow.kind === 'bio' || flow.step === 'current'
                ? t('lock.title')
                : flow.step === 'new'
                  ? t('pin.setupTitle')
                  : t('pin.confirmTitle')}
            </p>
            <PinPad onComplete={(p) => void onPin(p)} resetKey={resetKey} shake={!!flowMsg} />
            {flowMsg ? <Banner tone="danger">{flowMsg}</Banner> : null}
            <Button variant="ghost" onClick={() => setFlow({ kind: 'none' })}>{t('common.cancel')}</Button>
          </div>
        ) : null}
      </Card>

      <SyncCard />

      <Card className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t('security.ledger')}</h2>
        <Button onClick={() => verify.mutate()} busy={verify.isPending}>{t('security.verify')}</Button>
        {v ? (
          v.broken.length > 0 ? (
            <Banner tone="danger">{t('security.verifyBroken', { count: v.broken.length })}</Banner>
          ) : v.entries === 0 ? (
            <Banner tone="info">{t('security.verifyEmpty')}</Banner>
          ) : (
            <Banner tone="ok">{t('security.verifyOk', { entries: v.entries, loans: v.loans })}</Banner>
          )
        ) : null}
        {verify.error ? <Banner tone="danger">{String(verify.error)}</Banner> : null}
      </Card>
    </div>
  );
}

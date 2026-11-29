import { useEffect, useState } from 'react';
import { useSession } from '../app/SessionContext';
import { PinPad } from '../components/PinPad';
import { Banner, Card, Toggle } from '../components/ui';
import { useI18n } from '../i18n/i18n';
import { isWeakPin } from '../security/lockoutPolicy';

export function SetupPinScreen() {
  const { t } = useI18n();
  const session = useSession();
  const [first, setFirst] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const [busy, setBusy] = useState(false);
  const [bioAvailable, setBioAvailable] = useState(false);
  const [useBio, setUseBio] = useState(true);

  useEffect(() => {
    void session.store.biometricAvailability().then((a) => setBioAvailable(a.strong));
  }, [session]);

  const restart = (msg: string) => {
    setFirst(null);
    setError(msg);
    setResetKey((k) => k + 1);
  };

  const onComplete = async (pin: string) => {
    if (first === null) {
      if (isWeakPin(pin)) return restart(t('pin.weak'));
      setFirst(pin);
      setError(null);
      setResetKey((k) => k + 1);
      return;
    }
    if (pin !== first) return restart(t('pin.mismatch'));
    setBusy(true);
    try {
      await session.setupPin(pin, bioAvailable && useBio, session.biometricPrompt(t('lock.biometricPrompt'), t('common.cancel')));
    } catch (e) {
      setBusy(false);
      restart(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <>
      <div className="text-center">
        <h1 className="text-2xl font-bold">{first === null ? t('pin.setupTitle') : t('pin.confirmTitle')}</h1>
        <p className="mt-1 text-muted">{t('pin.setupSubtitle')}</p>
      </div>
      <PinPad onComplete={(p) => void onComplete(p)} resetKey={resetKey} disabled={busy} shake={!!error} />
      {error ? <Banner tone="danger">{error}</Banner> : null}
      {bioAvailable ? (
        <Card>
          <Toggle checked={useBio} onChange={setUseBio} label={t('pin.useBiometric')} description={t('pin.biometricHint')} />
        </Card>
      ) : null}
      {busy ? <p className="text-center text-muted" role="status">{t('common.working')}</p> : null}
    </>
  );
}

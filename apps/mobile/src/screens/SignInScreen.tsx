import { normalisePhone } from '@vsm/shared';
import { useState, type FormEvent } from 'react';
import { useSession } from '../app/SessionContext';
import { Banner, Button, Card, TextField } from '../components/ui';
import { useI18n } from '../i18n/i18n';

export function SignInScreen({ wiped }: { wiped: boolean }) {
  const { t } = useI18n();
  const session = useSession();
  const [tab, setTab] = useState<'email' | 'phone'>('phone');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [phone, setPhone] = useState('');
  const [code, setCode] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [localName, setLocalName] = useState('');
  const [localBiz, setLocalBiz] = useState('');

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('signin.errInvalid'));
    } finally {
      setBusy(false);
    }
  };

  const submitEmail = (e: FormEvent) => {
    e.preventDefault();
    void run(() => session.signInWithPassword(email, password));
  };

  const submitPhone = (e: FormEvent) => {
    e.preventDefault();
    const n = normalisePhone(phone);
    if (!n) return setError(t('signin.errInvalid'));
    if (!codeSentTo) {
      void run(async () => {
        await session.sendPhoneOtp(n);
        setCodeSentTo(n);
      });
    } else {
      if (!/^\d{6}$/.test(code)) return setError(t('signin.errInvalid'));
      void run(() => session.verifyPhoneOtp(codeSentTo, code));
    }
  };

  const submitLocal = (e: FormEvent) => {
    e.preventDefault();
    void run(() => session.startLocal(localName, localBiz));
  };

  return (
    <>
      {wiped ? <Banner tone="danger">{session.cloudConfigured ? t('signin.wiped') : t('signin.wipedLocal')}</Banner> : null}
      {session.cloudConfigured ? (
        <>
          <div>
            <h1 className="text-2xl font-bold">{t('signin.title')}</h1>
            <p className="mt-1 text-muted">{t('signin.subtitle')}</p>
          </div>
          <Card className="flex flex-col gap-4">
            <div role="tablist" className="grid grid-cols-2 gap-1 rounded-lg bg-canvas p-1">
              {(['phone', 'email'] as const).map((k) => (
                <button
                  key={k}
                  role="tab"
                  type="button"
                  aria-selected={tab === k}
                  onClick={() => {
                    setTab(k);
                    setError(null);
                  }}
                  className={`min-h-touch rounded-md font-medium ${tab === k ? 'bg-card text-ink shadow-sm' : 'text-muted'}`}
                >
                  {k === 'phone' ? t('signin.tabPhone') : t('signin.tabEmail')}
                </button>
              ))}
            </div>
            {tab === 'email' ? (
              <form onSubmit={submitEmail} className="flex flex-col gap-4" noValidate>
                <TextField label={t('signin.email')} type="email" autoComplete="username" inputMode="email" required
                  value={email} onChange={(e) => setEmail(e.target.value)} />
                <TextField label={t('signin.password')} type="password" autoComplete="current-password" required
                  value={password} onChange={(e) => setPassword(e.target.value)} />
                <Button type="submit" variant="primary" busy={busy}>{t('signin.submit')}</Button>
              </form>
            ) : (
              <form onSubmit={submitPhone} className="flex flex-col gap-4" noValidate>
                <TextField label={t('signin.phone')} type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210"
                  value={phone} disabled={!!codeSentTo} onChange={(e) => setPhone(e.target.value)} />
                {codeSentTo ? (
                  <TextField label={t('signin.code')} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
                    hint={t('signin.codeSent', { phone: `+${codeSentTo}` })}
                    value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
                ) : null}
                <Button type="submit" variant="primary" busy={busy}>
                  {codeSentTo ? t('signin.verify') : t('signin.sendCode')}
                </Button>
              </form>
            )}
          </Card>
        </>
      ) : (
        <>
          <div>
            <h1 className="text-2xl font-bold">{t('signin.localTitle')}</h1>
            <p className="mt-1 text-muted">{t('signin.notConfigured')}</p>
          </div>
          <Card>
            <form onSubmit={submitLocal} className="flex flex-col gap-4">
              <TextField label={t('signin.localName')} autoComplete="name" required maxLength={120}
                value={localName} onChange={(e) => setLocalName(e.target.value)} />
              <TextField label={t('signin.localBusiness')} autoComplete="organization" required maxLength={120}
                value={localBiz} onChange={(e) => setLocalBiz(e.target.value)} />
              <Button type="submit" variant="primary" busy={busy} disabled={!localName.trim() || !localBiz.trim()}>
                {t('signin.localStart')}
              </Button>
            </form>
          </Card>
        </>
      )}
      {error ? <Banner tone="danger">{error}</Banner> : null}
    </>
  );
}

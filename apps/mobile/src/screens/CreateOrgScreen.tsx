import { useState, type FormEvent } from 'react';
import { useSession } from '../app/SessionContext';
import { Banner, Button, Card, TextField } from '../components/ui';
import { useI18n } from '../i18n/i18n';

export function CreateOrgScreen() {
  const { t } = useI18n();
  const session = useSession();
  const [orgName, setOrgName] = useState('');
  const [branchName, setBranchName] = useState('');
  const [branchCode, setBranchCode] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const codeOk = /^[A-Z0-9_-]{1,16}$/.test(branchCode);
  const ready = orgName.trim() && branchName.trim() && codeOk && displayName.trim();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      await session.createOrg({ orgName, branchName, branchCode, displayName });
    } catch (err) {
      setError(err instanceof Error ? err.message : t('signin.errInvalid'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div>
        <h1 className="text-2xl font-bold">{t('org.title')}</h1>
        <p className="mt-1 text-muted">{t('org.subtitle')}</p>
      </div>
      <Card>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <TextField label={t('org.name')} required maxLength={120} autoComplete="organization"
            value={orgName} onChange={(e) => setOrgName(e.target.value)} />
          <TextField label={t('org.branchName')} required maxLength={120}
            value={branchName} onChange={(e) => setBranchName(e.target.value)} />
          <TextField label={t('org.branchCode')} required maxLength={16} autoCapitalize="characters"
            value={branchCode} onChange={(e) => setBranchCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ''))} />
          <TextField label={t('org.yourName')} required maxLength={120} autoComplete="name"
            value={displayName} onChange={(e) => setDisplayName(e.target.value)} />
          <Button type="submit" variant="primary" busy={busy} disabled={!ready}>{t('org.create')}</Button>
        </form>
      </Card>
      {error ? <Banner tone="danger">{error}</Banner> : null}
    </>
  );
}

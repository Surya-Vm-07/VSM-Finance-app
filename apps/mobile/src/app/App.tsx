import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { AuthLayout } from '../components/AuthLayout';
import { Banner, Button, Spinner } from '../components/ui';
import { useI18n } from '../i18n/i18n';
import { CreateOrgScreen } from '../screens/CreateOrgScreen';
import { LockScreen } from '../screens/LockScreen';
import { SetupPinScreen } from '../screens/SetupPinScreen';
import { SignInScreen } from '../screens/SignInScreen';
import { router } from './router';
import { usePhase, useSession } from './SessionContext';

/**
 * Security gate. Nothing below RouterProvider can render, and so nothing can
 * query the ledger, unless the vault is unlocked and the database is open.
 */
export function App() {
  const session = useSession();
  const phase = usePhase();
  const { t } = useI18n();
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { staleTime: 5_000, retry: false, gcTime: 60_000 } } }),
  );

  // Purge decrypted rows from memory whenever the vault locks or wipes.
  useEffect(() => session.onLock(() => queryClient.clear()), [session, queryClient]);

  // A sync run changes what the screens show: refresh status always, data only when rows moved.
  useEffect(
    () =>
      session.onSyncReport((r) => {
        void queryClient.invalidateQueries({ queryKey: ['sync'] });
        void queryClient.invalidateQueries({ queryKey: ['outbox'] });
        if (r.pushed + r.duplicates + r.pulled + r.rebased > 0) void queryClient.invalidateQueries();
      }),
    [session, queryClient],
  );

  useEffect(() => {
    void session.boot();
  }, [session]);

  const dev = !session.hardwareBacked;
  switch (phase.name) {
    case 'booting':
      return (
        <AuthLayout devWarning={false}>
          <div className="flex justify-center text-muted">
            <Spinner label={t('boot.loading')} />
          </div>
        </AuthLayout>
      );
    case 'fatal':
      return (
        <AuthLayout devWarning={dev}>
          <h1 className="text-2xl font-bold">{t('boot.fatal')}</h1>
          <Banner tone="danger">{phase.message}</Banner>
          <Button variant="primary" onClick={() => void session.boot()}>{t('common.retry')}</Button>
        </AuthLayout>
      );
    case 'signIn':
      return (
        <AuthLayout devWarning={dev}>
          <SignInScreen wiped={phase.wiped} />
        </AuthLayout>
      );
    case 'createOrg':
      return (
        <AuthLayout devWarning={dev}>
          <CreateOrgScreen />
        </AuthLayout>
      );
    case 'setupPin':
      return (
        <AuthLayout devWarning={dev}>
          <SetupPinScreen />
        </AuthLayout>
      );
    case 'locked':
      return (
        <AuthLayout devWarning={dev}>
          <LockScreen status={phase.status} />
        </AuthLayout>
      );
    case 'unlocked':
      return (
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      );
  }
}

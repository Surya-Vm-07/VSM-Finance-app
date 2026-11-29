import { createHashHistory, createRootRoute, createRoute, createRouter, Outlet, redirect } from '@tanstack/react-router';
import { useSession } from './SessionContext';
import { BrandMark, LanguageToggle } from '../components/AuthLayout';
import { Banner } from '../components/ui';
import { useI18n } from '../i18n/i18n';
import { SecurityScreen } from '../screens/SecurityScreen';

function UnlockedLayout() {
  const session = useSession();
  const { t } = useI18n();
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-line bg-card px-4 py-2">
        <BrandMark />
        <LanguageToggle />
      </header>
      {!session.hardwareBacked ? (
        <div className="px-4 pt-3">
          <Banner tone="warn">{t('dev.webBanner')}</Banner>
        </div>
      ) : null}
      <main className="mx-auto w-full max-w-3xl px-4 py-5">
        <Outlet />
      </main>
    </div>
  );
}

const rootRoute = createRootRoute({ component: UnlockedLayout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/security' });
  },
});

const securityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/security',
  component: SecurityScreen,
});

const routeTree = rootRoute.addChildren([indexRoute, securityRoute]);

// Hash history: deep links survive reloads from Capacitor's https://localhost
// origin without any server-side rewrite rules.
export const router = createRouter({ routeTree, history: createHashHistory(), defaultPreload: false });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

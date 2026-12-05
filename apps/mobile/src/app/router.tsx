import {
  Link,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  redirect,
} from '@tanstack/react-router';
import type { Uuid } from '@vsm/shared';
import { useSession } from './SessionContext';
import { BrandMark, LanguageToggle } from '../components/AuthLayout';
import { Banner } from '../components/ui';
import { useI18n, type MessageKey } from '../i18n/i18n';
import { LoanScreen } from '../screens/LoanScreen';
import { LoansScreen } from '../screens/LoansScreen';
import { NewLoanScreen } from '../screens/NewLoanScreen';
import { SecurityScreen } from '../screens/SecurityScreen';

const NAV: readonly { to: '/loans' | '/security'; label: MessageKey; icon: string }[] = [
  // Inline SVG paths (no icon font: the CSP forbids remote fonts).
  { to: '/loans', label: 'nav.loans', icon: 'M4 6h16M4 12h16M4 18h10' },
  { to: '/security', label: 'nav.security', icon: 'M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3z' },
];

function NavLinks({ variant }: { variant: 'rail' | 'tabs' }) {
  const { t } = useI18n();
  return (
    <>
      {NAV.map((n) => (
        <Link
          key={n.to}
          to={n.to}
          activeOptions={{ exact: false }}
          className={
            variant === 'tabs'
              ? 'flex min-h-touch flex-1 flex-col items-center justify-center gap-0.5 text-xs text-muted data-[status=active]:font-semibold data-[status=active]:text-primary'
              : 'flex min-h-touch items-center gap-3 rounded-lg px-3 text-muted hover:bg-hover data-[status=active]:bg-hover data-[status=active]:font-semibold data-[status=active]:text-primary'
          }
        >
          <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d={n.icon} />
          </svg>
          <span>{t(n.label)}</span>
        </Link>
      ))}
    </>
  );
}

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
      <div className="mx-auto flex w-full max-w-5xl">
        {/* Wide screens (tablets, desktop dev): a side rail. */}
        <nav aria-label={t('nav.label')} className="sticky top-16 hidden h-fit w-48 shrink-0 flex-col gap-1 p-4 min-[820px]:flex">
          <NavLinks variant="rail" />
        </nav>
        <main className="mx-auto w-full max-w-3xl px-4 pt-5 pb-24 min-[820px]:pb-8">
          <Outlet />
        </main>
      </div>
      {/* Phones: bottom tabs within thumb reach. */}
      <nav
        aria-label={t('nav.label')}
        className="fixed inset-x-0 bottom-0 z-10 flex border-t border-line bg-card pb-[env(safe-area-inset-bottom)] min-[820px]:hidden"
      >
        <NavLinks variant="tabs" />
      </nav>
    </div>
  );
}

const rootRoute = createRootRoute({ component: UnlockedLayout });

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    throw redirect({ to: '/loans' });
  },
});

const loansRoute = createRoute({ getParentRoute: () => rootRoute, path: '/loans', component: LoansScreen });

const newLoanRoute = createRoute({ getParentRoute: () => rootRoute, path: '/loans/new', component: NewLoanScreen });

function LoanRouteScreen() {
  const { loanId } = loanRoute.useParams();
  // Keyed so switching loans resets the collect and reversal forms.
  return <LoanScreen key={loanId} loanId={loanId as Uuid} />;
}

const loanRoute = createRoute({ getParentRoute: () => rootRoute, path: '/loans/$loanId', component: LoanRouteScreen });

const securityRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/security',
  component: SecurityScreen,
});

const routeTree = rootRoute.addChildren([indexRoute, loansRoute, newLoanRoute, loanRoute, securityRoute]);

// Hash history: deep links survive reloads from Capacitor's https://localhost
// origin without any server-side rewrite rules.
export const router = createRouter({ routeTree, history: createHashHistory(), defaultPreload: false });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}

import type { ReactNode } from 'react';
import { useI18n } from '../i18n/i18n';
import { Banner } from './ui';

export function LanguageToggle() {
  const { lang, setLang, t } = useI18n();
  return (
    <button
      type="button"
      onClick={() => setLang(lang === 'en' ? 'ta' : 'en')}
      aria-label={t('lang.toggleLabel')}
      className="min-h-touch rounded-full border border-line bg-card px-4 text-sm font-medium text-ink hover:bg-hover"
    >
      {t('lang.toggle')}
    </button>
  );
}

export function BrandMark() {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-3">
      <svg aria-hidden="true" viewBox="0 0 40 40" className="size-10">
        <rect width="40" height="40" rx="10" className="fill-primary" />
        <path d="M11 13h5l4 11 4-11h5l-7 16h-4z" className="fill-on-primary" />
      </svg>
      <div className="leading-tight">
        <div className="font-display text-lg font-bold">{t('app.name')}</div>
        <div className="text-sm text-muted">{t('app.tagline')}</div>
      </div>
    </div>
  );
}

/** Full-screen frame for the pre-unlock flow (sign-in, setup, lock). */
export function AuthLayout({ children, devWarning }: { children: ReactNode; devWarning: boolean }) {
  const { t } = useI18n();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="flex items-center justify-between gap-3 px-4 py-3">
        <BrandMark />
        <LanguageToggle />
      </header>
      {devWarning ? (
        <div className="px-4">
          <Banner tone="warn">{t('dev.webBanner')}</Banner>
        </div>
      ) : null}
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-6">{children}</main>
    </div>
  );
}

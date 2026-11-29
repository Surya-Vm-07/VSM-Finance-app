import { Preferences } from '@capacitor/preferences';
import { createContext, use, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import en from './en.json';
import ta from './ta.json';

export type MessageKey = keyof typeof en;
export type Lang = 'en' | 'ta';

// Compile-time completeness: Tamil must define every English key.
const DICTS: Record<Lang, Record<MessageKey, string>> = { en, ta: ta satisfies Record<MessageKey, string> };

const LANG_PREF = 'ui.lang';

export function format(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}

export function translate(lang: Lang, key: MessageKey, vars?: Record<string, string | number>): string {
  return format(DICTS[lang][key], vars);
}

interface I18n {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}

const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLangState] = useState<Lang>('en');

  useEffect(() => {
    void Preferences.get({ key: LANG_PREF }).then(({ value }) => {
      if (value === 'en' || value === 'ta') setLangState(value);
    });
  }, []);

  useEffect(() => {
    document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    void Preferences.set({ key: LANG_PREF, value: l });
  }, []);

  const value = useMemo<I18n>(
    () => ({ lang, setLang, t: (key, vars) => translate(lang, key, vars) }),
    [lang, setLang],
  );
  return <Ctx value={value}>{children}</Ctx>;
}

export function useI18n(): I18n {
  const v = use(Ctx);
  if (!v) throw new Error('useI18n outside I18nProvider');
  return v;
}

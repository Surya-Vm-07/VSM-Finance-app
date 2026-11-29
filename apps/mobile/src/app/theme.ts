import { Preferences } from '@capacitor/preferences';

export type ThemeChoice = 'auto' | 'light' | 'dark';
const PREF = 'ui.theme';

function apply(choice: ThemeChoice): void {
  const dark = choice === 'dark' || (choice === 'auto' && window.matchMedia('(prefers-color-scheme: dark)').matches);
  document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#0d1424' : '#2b4c8c');
}

let current: ThemeChoice = 'auto';

/** Resolve and apply the theme before first paint, then follow OS changes. */
export async function initTheme(): Promise<void> {
  apply(current);
  const { value } = await Preferences.get({ key: PREF });
  if (value === 'light' || value === 'dark' || value === 'auto') current = value;
  apply(current);
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => apply(current));
}

export function setTheme(choice: ThemeChoice): void {
  current = choice;
  apply(choice);
  void Preferences.set({ key: PREF, value: choice });
}

export function getTheme(): ThemeChoice {
  return current;
}

import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { useCallback, useEffect, useRef, useState } from 'react';
import { PIN_LENGTH } from '../security/lockoutPolicy';
import { useI18n } from '../i18n/i18n';

interface Props {
  onComplete: (pin: string) => void;
  disabled?: boolean;
  /** Bump to clear the entry (e.g. after a wrong PIN) and play the shake. */
  resetKey?: number;
  shake?: boolean;
}

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'] as const;

function tap() {
  void Haptics.impact({ style: ImpactStyle.Light }).catch(() => undefined);
}

/**
 * Numeric PIN entry with large (64px) keys, hardware-keyboard support and a
 * live region announcing progress (never the digits) to screen readers.
 */
export function PinPad({ onComplete, disabled = false, resetKey = 0, shake = false }: Props) {
  const { t } = useI18n();
  const [pin, setPin] = useState('');
  // The ref is the source of truth so a completed PIN is submitted exactly
  // once (state updaters may run twice under StrictMode).
  const pinRef = useRef('');

  useEffect(() => {
    pinRef.current = '';
    setPin('');
  }, [resetKey]);

  const press = useCallback(
    (k: string) => {
      if (disabled) return;
      const p = pinRef.current;
      let next: string;
      if (k === 'del') next = p.slice(0, -1);
      else if (p.length < PIN_LENGTH) next = p + k;
      else return;
      tap();
      pinRef.current = next;
      setPin(next);
      if (next.length === PIN_LENGTH && k !== 'del') onComplete(next);
    },
    [disabled, onComplete],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('del');
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [press]);

  return (
    <div className="flex flex-col items-center gap-6">
      <div className={`flex gap-3 ${shake ? 'animate-shake' : ''}`} aria-hidden="true">
        {Array.from({ length: PIN_LENGTH }, (_, i) => (
          <span
            key={i}
            className={`size-3.5 rounded-full border-2 transition ${
              i < pin.length ? 'border-primary bg-primary' : 'border-muted bg-transparent'
            }`}
          />
        ))}
      </div>
      <p className="sr-only" aria-live="polite">
        {t('pin.entered', { n: pin.length })}
      </p>
      <div className="grid grid-cols-3 gap-3" role="group" aria-label={t('lock.title')}>
        {KEYS.map((k, i) =>
          k === '' ? (
            <span key={i} />
          ) : (
            <button
              key={i}
              type="button"
              disabled={disabled}
              onClick={() => press(k)}
              aria-label={k === 'del' ? t('pin.delete') : t('pin.digit', { n: k })}
              className="num flex size-16 items-center justify-center rounded-full border border-line bg-card text-2xl font-semibold text-ink transition active:scale-95 active:bg-tint disabled:opacity-40"
            >
              {k === 'del' ? (
                <svg aria-hidden="true" viewBox="0 0 24 24" className="size-6" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 5H9l-6 7 6 7h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1Z" strokeLinejoin="round" />
                  <path d="m17 9-6 6m0-6 6 6" strokeLinecap="round" />
                </svg>
              ) : (
                k
              )}
            </button>
          ),
        )}
      </div>
    </div>
  );
}

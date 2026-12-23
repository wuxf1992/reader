import { useI18n } from '../i18n/index.ts';
import { useState } from 'react';
import { saveThemePreference, type ThemePreference } from './theme.ts';
import { ThemePicker } from './theme-picker.tsx';
import { useThemeState } from './use-theme.ts';

export function ThemeSettings({ scope }: { scope: string }) {
  const { t } = useI18n();
  const { preference, systemDark } = useThemeState(scope);
  const [error, setError] = useState(''),
    [saved, setSaved] = useState(false);
  function save(next: ThemePreference) {
    setError('');
    setSaved(false);
    try {
      saveThemePreference(scope, next);
      setSaved(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('media.theme.saveFailed'));
    }
  }
  return (
    <section className="theme-settings">
      <p className="theme-settings-note">{t('custom.themeIntro')}</p>
      <ThemePicker preference={preference} systemDark={systemDark} onChange={save} />
      {saved && <p role="status">{t('media.theme.saved')}</p>}
      {error && (
        <p className="media-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

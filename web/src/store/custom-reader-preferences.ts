import { PALETTES, clampBrightness, type ThemeMode } from '../render/theme.ts';
import { CHINESE_VARIANTS } from '../shared/chinese-variant.ts';
import type { AppSettings } from './settings.ts';

export function normalizeReaderPreferences(settings: AppSettings, parsed: Partial<AppSettings>, defaults: AppSettings) {
  settings.pageInsets = normalizePageInsets(parsed.pageInsets, defaults.pageInsets);
  settings.brightness = clampBrightness(settings.brightness);
  if (!CHINESE_VARIANTS.some((option) => option.value === settings.chineseVariant))
    settings.chineseVariant = 'original';
  if (typeof settings.theme !== 'string' || !Object.prototype.hasOwnProperty.call(PALETTES, settings.theme)) {
    settings.theme = defaults.theme;
  }
  for (const key of ['lastDayTheme', 'lastNightTheme'] as const) {
    const scheme = key === 'lastDayTheme' ? 'light' : 'dark';
    const theme = settings[key];
    if (
      typeof theme !== 'string' ||
      !Object.prototype.hasOwnProperty.call(PALETTES, theme) ||
      PALETTES[theme].scheme !== scheme
    ) {
      settings[key] = defaults[key];
    }
    if (!parsed[key] && PALETTES[settings.theme].scheme === scheme) settings[key] = settings.theme;
  }
  if (typeof settings.autoCache !== 'boolean') settings.autoCache = defaults.autoCache;
  if (
    !Number.isInteger(settings.autoCacheChapters) ||
    settings.autoCacheChapters < 1 ||
    settings.autoCacheChapters > 50
  ) {
    settings.autoCacheChapters = defaults.autoCacheChapters;
  }
}

export function normalizePageInsets(
  value: AppSettings['pageInsets'] | undefined,
  defaults: AppSettings['pageInsets'],
): AppSettings['pageInsets'] {
  const insets = { ...defaults };
  for (const edge of Object.keys(insets) as Array<keyof typeof insets>) {
    const number = value?.[edge];
    if (typeof number === 'number' && Number.isFinite(number))
      insets[edge] = Math.max(0, Math.min(80, Math.round(number)));
  }
  return insets;
}

export function withThemeMemory(settings: AppSettings, patch: Partial<AppSettings>): Partial<AppSettings> {
  if (!patch.theme) return patch;
  const memoryKey = (theme: ThemeMode) => (PALETTES[theme].scheme === 'dark' ? 'lastNightTheme' : 'lastDayTheme');
  return {
    [memoryKey(settings.theme)]: settings.theme,
    readingTheme: `local-${patch.theme}`,
    paper: 'theme',
    paperFollowsDark: false,
    ...patch,
    [memoryKey(patch.theme)]: patch.theme,
  };
}

import { t, useI18n } from '../shared/i18n/index.ts';
import { type JSX, useState } from 'react';
import { MIN_BRIGHTNESS } from '../render/theme.ts';
import { CHINESE_VARIANTS } from '../shared/chinese-variant.ts';
import {
  resolveTheme,
  selectedTheme,
  themeOptions,
  themeTokens,
  selectTheme,
  selectThemeMode,
  systemPrefersDark,
} from '../shared/theme/theme.ts';
import { ThemePicker } from '../shared/theme/theme-picker.tsx';
import type { AppSettings } from '../store/settings.ts';
import { DEFAULT_APP_SETTINGS, READOUT_FIELDS, READOUT_OPTIONS, type ReadoutMode } from '../store/settings.ts';
import { Sheet } from './sheet.tsx';
import { Button, IconButton, SectionTitle, SwitchRow } from './toolkit.tsx';
import { Icon } from './icon.tsx';
import { normalizeTapZones } from './tap-zones.ts';
import type { ChromeHandlers, ChromeState, SettingsControls } from './reader-chrome.tsx';

const FONT_SIZE_BASE = 20;

type SettingsSection = 'quick' | 'text' | 'theme' | 'behavior' | 'display' | 'speech';
const SETTINGS_TITLES: Record<SettingsSection, string> = {
  get quick() {
    return t('reader.chrome.readingSettings');
  },
  get text() {
    return t('custom.reader.fontAndSpacing');
  },
  get theme() {
    return t('custom.reader.allColors');
  },
  get behavior() {
    return t('custom.reader.pageTurnsAndTaps');
  },
  get display() {
    return t('custom.reader.displaySettings');
  },
  get speech() {
    return t('reader.tools.tab.speech');
  },
};

export function ReaderSettings({
  state,
  handlers,
  controls,
}: {
  state: ChromeState;
  handlers: ChromeHandlers;
  controls: SettingsControls;
}): JSX.Element {
  const { SliderRow, SpeechSettings } = controls;
  useI18n();
  const [section, setSection] = useState<SettingsSection>(state.settingsTab === 'speech' ? 'speech' : 'quick');
  const [directSpeech, setDirectSpeech] = useState(state.settingsTab === 'speech');
  const theme = handlers.theme(),
    systemDark = systemPrefersDark();
  const selected = selectedTheme(theme.preference, systemDark);
  const favorites = ['paper-white', 'local-kraft-day', 'paper-green', 'local-wechat-night'] as const;
  return (
    <Sheet
      className={`reader-settings${section === 'speech' ? ' speech-sheet' : ''}`}
      title={SETTINGS_TITLES[section]}
      onClose={() => handlers.toggleSettings(state.settingsTab)}
      onBack={section !== 'quick' && !directSpeech ? () => setSection('quick') : undefined}
      actions={
        section !== 'quick' ? (
          <IconButton
            className="reader-settings-back"
            icon="arrow-left"
            label={t('custom.reader.backToReadingSettings')}
            onClick={() => {
              setDirectSpeech(false);
              setSection('quick');
            }}
          />
        ) : null
      }
      footer={
        section === 'quick' ? (
          <nav className="reader-settings-links" aria-label={t('custom.reader.detailedReadingSettings')}>
            <button type="button" onClick={() => setSection('behavior')}>
              <span>{t('custom.reader.pageTurnsAndTaps')}</span>
              <Icon name="chevron-right" size={16} />
            </button>
            <button type="button" onClick={() => setSection('display')}>
              <span>{t('custom.reader.displaySettings')}</span>
              <Icon name="chevron-right" size={16} />
            </button>
            <button type="button" onClick={() => setSection('speech')}>
              <span>{t('custom.reader.readAloudSettings')}</span>
              <Icon name="chevron-right" size={16} />
            </button>
            {handlers.onTools && (
              <button type="button" onClick={handlers.onTools}>
                <span>{t('reader.tools.title')}</span>
                <Icon name="chevron-right" size={16} />
              </button>
            )}
          </nav>
        ) : null
      }
    >
      {section === 'quick' ? (
        <div className="reader-settings-home">
          <SliderRow
            label={t('custom.reader.pageBrightness')}
            value={state.brightness}
            min={MIN_BRIGHTNESS}
            max={1}
            step={0.05}
            format={(value) => `${Math.round(value * 100)}%`}
            onChange={(brightness) => handlers.onSetting({ brightness })}
          />
          {state.layout !== 'fixed' && (
            <div className="reader-font-size">
              <span>{t('reader.settings.fontSize')}</span>
              <div className="reader-size-stepper" role="group" aria-label={t('reader.settings.fontSize')}>
                <IconButton
                  icon="minus"
                  label={t('custom.reader.decreaseFontSize')}
                  disabled={state.fontScale <= 0.8}
                  onClick={() =>
                    handlers.onSetting({ fontScale: Math.max(0.8, Math.round((state.fontScale - 0.05) * 100) / 100) })
                  }
                />
                <output aria-live="polite" aria-label={t('custom.reader.currentFontSize')}>
                  {Math.round(state.fontScale * FONT_SIZE_BASE)}
                </output>
                <IconButton
                  icon="plus"
                  label={t('custom.reader.increaseFontSize')}
                  disabled={state.fontScale >= 2.2}
                  onClick={() =>
                    handlers.onSetting({ fontScale: Math.min(2.2, Math.round((state.fontScale + 0.05) * 100) / 100) })
                  }
                />
              </div>
              <button type="button" className="reader-font-more" onClick={() => setSection('text')}>
                {t('custom.reader.fontAndSpacing')}
                <Icon name="chevron-right" size={14} />
              </button>
            </div>
          )}
          <div className="reader-quick-themes" role="group" aria-label={t('custom.reader.favoriteColors')}>
            {favorites.map((id) => {
              const option = themeOptions.find((item) => item.value === id)!;
              const tokens = themeTokens(resolveTheme(id, theme.surface.mode));
              return (
                <button
                  type="button"
                  key={id}
                  aria-label={t('custom.reader.colorP', { p0: option.label })}
                  aria-pressed={selected === id}
                  onClick={() => handlers.onTheme(selectTheme(theme.preference, id))}
                >
                  <span className="reader-quick-color" style={{ backgroundColor: tokens.bg, color: tokens.ink }}>
                    {selected === id && <Icon name="check" size={20} />}
                  </span>
                  <span>{option.label}</span>
                </button>
              );
            })}
            <button type="button" className="reader-all-themes" onClick={() => setSection('theme')}>
              <span className="reader-quick-color">
                <Icon name="palette" size={20} />
              </span>
              <span>{t('custom.reader.moreColors')}</span>
            </button>
          </div>
          <SwitchRow
            label={t('custom.reader.followSystemAppearance')}
            hint=""
            checked={theme.preference.mode === 'system'}
            onChange={(follow) =>
              handlers.onTheme(selectThemeMode(theme.preference, follow ? 'system' : theme.surface.mode))
            }
          />
        </div>
      ) : section === 'theme' ? (
        <ThemePicker preference={theme.preference} systemDark={systemDark} onChange={handlers.onTheme} />
      ) : section === 'speech' ? (
        <>
          <SpeechSettings state={state} handlers={handlers} />
        </>
      ) : (
        <SettingsBody controls={controls} section={section} state={state} handlers={handlers} />
      )}
    </Sheet>
  );
}

function SettingsBody({
  controls,
  section,
  state,
  handlers,
}: {
  controls: SettingsControls;
  section: 'text' | 'behavior' | 'display';
  state: ChromeState;
  handlers: ChromeHandlers;
}): JSX.Element {
  const { LINE_HEIGHT_LADDER, SegmentedRow, SelectRow, SliderRow, TapZoneEditor } = controls;
  if (section === 'text')
    return (
      <>
        <SliderRow
          label={t('reader.settings.fontSize')}
          value={Math.round(state.fontScale * FONT_SIZE_BASE)}
          min={16}
          max={44}
          step={1}
          format={String}
          onChange={(fontSize) => handlers.onSetting({ fontScale: fontSize / FONT_SIZE_BASE })}
        />
        <SelectRow
          label={t('reader.settings.font')}
          options={[
            { value: 'inherit', label: t('reader.settings.original') },
            { value: 'system-ui, -apple-system, "Noto Sans SC", sans-serif', label: t('reader.settings.fontSans') },
            {
              value: '"Songti SC", "Noto Serif SC", "Source Han Serif SC", SimSun, serif',
              label: t('reader.settings.fontSong'),
            },
            { value: '"Kaiti SC", KaiTi, "Noto Serif SC", serif', label: t('reader.settings.fontKai') },
            {
              value: '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif',
              label: t('reader.settings.fontPingFang'),
            },
          ]}
          value={state.fontFamily}
          onChange={(fontFamily) => handlers.onSetting({ fontFamily })}
        />
        <SegmentedRow
          label={t('reader.settings.lineHeight')}
          options={LINE_HEIGHT_LADDER.map((value) => ({
            value,
            label: value === 'inherit' ? t('reader.settings.original') : value,
          }))}
          value={state.lineHeight}
          onChange={(lineHeight) => handlers.onSetting({ lineHeight })}
        />
        <SegmentedRow
          label={t('reader.settings.align')}
          options={[
            { value: 'inherit', label: t('reader.settings.original') },
            { value: 'start', label: t('reader.settings.alignStart') },
            { value: 'justify', label: t('reader.settings.alignJustify') },
          ]}
          value={state.textAlign}
          onChange={(value) => handlers.onSetting({ textAlign: value as AppSettings['textAlign'] })}
        />
        <SegmentedRow
          label={t('custom.reader.chineseCharacterConversionGlobal')}
          options={[...CHINESE_VARIANTS]}
          value={state.chineseVariant ?? 'original'}
          onChange={(value) => handlers.onSetting({ chineseVariant: value as AppSettings['chineseVariant'] })}
        />
        {state.showTxtRows && (
          <>
            <SliderRow
              label={t('reader.settings.indent')}
              value={state.txtIndent}
              min={0}
              max={4}
              step={0.25}
              format={(value) =>
                value === 0 ? t('reader.settings.none') : t('custom.reader.pEm', { p0: value.toFixed(2) })
              }
              onChange={(txtIndent) => handlers.onSetting({ txtIndent })}
            />
            <SliderRow
              label={t('reader.settings.paragraphGap')}
              value={state.txtParagraphGap}
              min={0}
              max={1.5}
              step={0.05}
              format={(value) =>
                value === 0 ? t('reader.settings.none') : t('custom.reader.pEm', { p0: value.toFixed(2) })
              }
              onChange={(txtParagraphGap) => handlers.onSetting({ txtParagraphGap })}
            />
            {state.showEncodingRow && (
              <SelectRow
                label={t('reader.settings.txtEncoding')}
                options={['', 'utf-8', 'gb18030', 'big5', 'shift_jis', 'euc-jp', 'euc-kr', 'utf-16le', 'utf-16be'].map(
                  (value) => ({
                    value,
                    label: value || t('reader.settings.autoDetect'),
                  }),
                )}
                value={state.txtEncoding}
                onChange={(txtEncoding) => handlers.onSetting({ txtEncoding })}
              />
            )}
          </>
        )}
      </>
    );
  if (section === 'display')
    return (
      <>
        <SectionTitle>{t('custom.reader.pageMargins')}</SectionTitle>
        {state.layout !== 'fixed' && (
          <SliderRow
            label={t('custom.reader.basePageMargin')}
            value={state.pageMargin}
            min={0}
            max={4}
            step={0.25}
            format={(value) => `${value.toFixed(2)}rem`}
            onChange={(pageMargin) => handlers.onSetting({ pageMargin })}
          />
        )}
        {(['top', 'bottom', 'left', 'right'] as const).map((edge, index) => (
          <SliderRow
            key={edge}
            label={
              [
                t('custom.reader.topMargin'),
                t('custom.reader.bottomMargin'),
                t('custom.reader.leftMargin'),
                t('custom.reader.rightMargin'),
              ][index]!
            }
            value={(state.pageInsets ?? DEFAULT_APP_SETTINGS.pageInsets)[edge]}
            min={0}
            max={80}
            step={2}
            format={(value) => `${value}px`}
            onChange={(value) =>
              handlers.onSetting({
                pageInsets: { ...(state.pageInsets ?? DEFAULT_APP_SETTINGS.pageInsets), [edge]: value },
              })
            }
          />
        ))}
        <SectionTitle>{t('reader.settings.readouts')}</SectionTitle>
        {READOUT_FIELDS.map(({ key, label }) => (
          <SelectRow
            key={key}
            label={label}
            options={READOUT_OPTIONS}
            value={state[key] ?? DEFAULT_APP_SETTINGS[key]}
            onChange={(value) => handlers.onSetting({ [key]: value as ReadoutMode })}
          />
        ))}
      </>
    );
  return (
    <>
      {state.layout !== 'fixed' && (
        <SegmentedRow
          label={t('reader.settings.flow')}
          options={[
            { value: 'scroll', label: t('reader.settings.flowScroll') },
            { value: 'paged', label: t('reader.settings.flowPaged') },
          ]}
          value={state.mode}
          onChange={(value) => handlers.onSetting({ mode: value as AppSettings['mode'] })}
        />
      )}
      {state.layout !== 'fixed' && state.mode === 'scroll' && (
        <SegmentedRow
          label={t('reader.settings.focus')}
          options={[
            { value: 'off', label: t('reader.settings.off') },
            { value: 'on', label: t('reader.settings.on') },
          ]}
          value={state.focusMode ? 'on' : 'off'}
          onChange={(value) => handlers.onSetting({ focus: value === 'on' })}
        />
      )}
      <SegmentedRow
        label={t('reader.settings.animation')}
        options={[
          { value: 'slide', label: t('reader.settings.animationSlide') },
          { value: 'fade', label: t('reader.settings.animationFade') },
          { value: 'none', label: t('reader.settings.none') },
        ]}
        value={state.pageAnimation}
        onChange={(value) => handlers.onSetting({ pageAnimation: value as AppSettings['pageAnimation'] })}
      />
      <TapZoneEditor
        grid={normalizeTapZones(state.tapZones, state.tapZone)}
        onChange={(tapZones) => handlers.onSetting({ tapZones })}
      />
      {state.pdfMode !== 'none' && handlers.onPdfMode ? (
        <>
          <SegmentedRow
            label={t('reader.settings.pdfMode')}
            options={[
              { value: 'pdfjs', label: t('reader.settings.pdfPages') },
              { value: 'enhanced', label: t('reader.settings.pdfEnhanced') },
            ]}
            value={state.pdfMode}
            disabled={state.pdfModeBusy}
            onChange={(value) => handlers.onPdfMode!(value as 'pdfjs' | 'enhanced')}
          />
          <p className="reader-setting-hint">
            {state.pdfMode === 'enhanced'
              ? t('custom.reader.organizeTextIntoChaptersUsing')
              : t('reader.settings.pdfPagesHint')}
          </p>
        </>
      ) : null}
      {state.showFitRow && (
        <SegmentedRow
          label={t('reader.settings.fit')}
          options={[
            { value: 'contain', label: t('reader.settings.fitContain') },
            { value: 'width', label: t('reader.settings.fitWidth') },
          ]}
          value={state.fit}
          onChange={(value) => handlers.onSetting({ fit: value as AppSettings['fit'] })}
        />
      )}
      {state.showDirectionRow && (
        <SegmentedRow
          label={t('reader.settings.direction')}
          options={[
            { value: 'ltr', label: t('reader.settings.ltr') },
            { value: 'rtl', label: t('reader.settings.rtl') },
          ]}
          value={state.comicDirection}
          onChange={(value) => handlers.onSetting({ comicDirection: value as AppSettings['comicDirection'] })}
        />
      )}
      <Button
        onClick={() => {
          handlers.onSetting({ pageAnimation: 'none', mode: 'paged' });
          handlers.onTheme(selectTheme(handlers.theme().preference, 'paper-white'));
        }}
      >
        {t('reader.settings.einkApply')}
      </Button>
      <p className="muted">{t('custom.reader.whitePaperPagedReadingAnd')}</p>
    </>
  );
}

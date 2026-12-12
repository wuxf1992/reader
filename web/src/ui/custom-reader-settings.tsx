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
import {
  LINE_HEIGHT_LADDER,
  SegmentedRow,
  SelectRow,
  SliderRow,
  SpeechSettings,
  TapZoneEditor,
  type ChromeHandlers,
  type ChromeState,
} from './reader-chrome.tsx';

const FONT_SIZE_BASE = 20;

type SettingsSection = 'quick' | 'text' | 'theme' | 'behavior' | 'display' | 'speech';
const SETTINGS_TITLES: Record<SettingsSection, string> = {
  quick: '阅读设置',
  text: '字体与间距',
  theme: '全部配色',
  behavior: '翻页与点击',
  display: '显示设置',
  speech: '朗读',
};

export function ReaderSettings({ state, handlers }: { state: ChromeState; handlers: ChromeHandlers }): JSX.Element {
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
            icon="arrow-left"
            label="返回阅读设置"
            onClick={() => {
              setDirectSpeech(false);
              setSection('quick');
            }}
          />
        ) : null
      }
      footer={
        section === 'quick' ? (
          <nav className="reader-settings-links" aria-label="详细阅读设置">
            <button type="button" onClick={() => setSection('behavior')}>
              <span>翻页与点击</span>
              <Icon name="chevron-right" size={16} />
            </button>
            <button type="button" onClick={() => setSection('display')}>
              <span>显示设置</span>
              <Icon name="chevron-right" size={16} />
            </button>
            <button type="button" onClick={() => setSection('speech')}>
              <span>朗读设置</span>
              <Icon name="chevron-right" size={16} />
            </button>
            {handlers.onTools && (
              <button type="button" onClick={handlers.onTools}>
                <span>阅读工具</span>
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
            label="页面亮度"
            value={state.brightness}
            min={MIN_BRIGHTNESS}
            max={1}
            step={0.05}
            format={(value) => `${Math.round(value * 100)}%`}
            onChange={(brightness) => handlers.onSetting({ brightness })}
          />
          {state.layout !== 'fixed' && (
            <div className="reader-font-size">
              <span>字号</span>
              <div className="reader-size-stepper" role="group" aria-label="字号">
                <IconButton
                  icon="minus"
                  label="减小字号"
                  disabled={state.fontScale <= 0.8}
                  onClick={() =>
                    handlers.onSetting({ fontScale: Math.max(0.8, Math.round((state.fontScale - 0.05) * 100) / 100) })
                  }
                />
                <output aria-live="polite" aria-label="当前字号">
                  {Math.round(state.fontScale * FONT_SIZE_BASE)}
                </output>
                <IconButton
                  icon="plus"
                  label="增大字号"
                  disabled={state.fontScale >= 2.2}
                  onClick={() =>
                    handlers.onSetting({ fontScale: Math.min(2.2, Math.round((state.fontScale + 0.05) * 100) / 100) })
                  }
                />
              </div>
              <button type="button" className="reader-font-more" onClick={() => setSection('text')}>
                字体与间距
                <Icon name="chevron-right" size={14} />
              </button>
            </div>
          )}
          <div className="reader-quick-themes" role="group" aria-label="常用配色">
            {favorites.map((id) => {
              const option = themeOptions.find((item) => item.value === id)!;
              const tokens = themeTokens(resolveTheme(id, theme.surface.mode));
              return (
                <button
                  type="button"
                  key={id}
                  aria-label={`配色：${option.label}`}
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
              <span>更多配色</span>
            </button>
          </div>
          <SwitchRow
            label="跟随系统明暗"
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
        <SettingsBody section={section} state={state} handlers={handlers} />
      )}
    </Sheet>
  );
}

function SettingsBody({
  section,
  state,
  handlers,
}: {
  section: 'text' | 'behavior' | 'display';
  state: ChromeState;
  handlers: ChromeHandlers;
}): JSX.Element {
  if (section === 'text')
    return (
      <>
        <SliderRow
          label="字号"
          value={Math.round(state.fontScale * FONT_SIZE_BASE)}
          min={16}
          max={44}
          step={1}
          format={String}
          onChange={(fontSize) => handlers.onSetting({ fontScale: fontSize / FONT_SIZE_BASE })}
        />
        <SelectRow
          label="字体"
          options={[
            { value: 'inherit', label: '原书' },
            { value: 'system-ui, -apple-system, "Noto Sans SC", sans-serif', label: '系统黑体' },
            { value: '"Songti SC", "Noto Serif SC", "Source Han Serif SC", SimSun, serif', label: '宋体' },
            { value: '"Kaiti SC", KaiTi, "Noto Serif SC", serif', label: '楷体' },
            { value: '"PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif', label: '苹方/雅黑' },
          ]}
          value={state.fontFamily}
          onChange={(fontFamily) => handlers.onSetting({ fontFamily })}
        />
        <SegmentedRow
          label="行距"
          options={LINE_HEIGHT_LADDER.map((value) => ({ value, label: value === 'inherit' ? '原书' : value }))}
          value={state.lineHeight}
          onChange={(lineHeight) => handlers.onSetting({ lineHeight })}
        />
        <SegmentedRow
          label="对齐"
          options={[
            { value: 'inherit', label: '原书' },
            { value: 'start', label: '左对齐' },
            { value: 'justify', label: '两端对齐' },
          ]}
          value={state.textAlign}
          onChange={(value) => handlers.onSetting({ textAlign: value as AppSettings['textAlign'] })}
        />
        <SegmentedRow
          label="繁简转换（全局）"
          options={[...CHINESE_VARIANTS]}
          value={state.chineseVariant ?? 'original'}
          onChange={(value) => handlers.onSetting({ chineseVariant: value as AppSettings['chineseVariant'] })}
        />
        {state.showTxtRows && (
          <>
            <SliderRow
              label="段落缩进"
              value={state.txtIndent}
              min={0}
              max={4}
              step={0.25}
              format={(value) => (value === 0 ? '无' : `${value.toFixed(2)} 字`)}
              onChange={(txtIndent) => handlers.onSetting({ txtIndent })}
            />
            <SliderRow
              label="段间距"
              value={state.txtParagraphGap}
              min={0}
              max={1.5}
              step={0.05}
              format={(value) => (value === 0 ? '无' : `${value.toFixed(2)} 字`)}
              onChange={(txtParagraphGap) => handlers.onSetting({ txtParagraphGap })}
            />
            {state.showEncodingRow && (
              <SelectRow
                label="TXT 编码"
                options={['', 'utf-8', 'gb18030', 'big5', 'shift_jis', 'euc-jp', 'euc-kr', 'utf-16le', 'utf-16be'].map(
                  (value) => ({
                    value,
                    label: value || '自动识别',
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
        <SectionTitle>页面留白</SectionTitle>
        {state.layout !== 'fixed' && (
          <SliderRow
            label="基础页边距"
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
            label={['上边距', '下边距', '左边距', '右边距'][index]!}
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
        <SectionTitle>页眉页脚</SectionTitle>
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
          label="翻页方式"
          options={[
            { value: 'scroll', label: '滚动' },
            { value: 'paged', label: '翻页' },
          ]}
          value={state.mode}
          onChange={(value) => handlers.onSetting({ mode: value as AppSettings['mode'] })}
        />
      )}
      {state.layout !== 'fixed' && state.mode === 'scroll' && (
        <SegmentedRow
          label="专注模式"
          options={[
            { value: 'off', label: '关' },
            { value: 'on', label: '开' },
          ]}
          value={state.focusMode ? 'on' : 'off'}
          onChange={(value) => handlers.onSetting({ focus: value === 'on' })}
        />
      )}
      <SegmentedRow
        label="翻页动画"
        options={[
          { value: 'slide', label: '滑动' },
          { value: 'fade', label: '淡入' },
          { value: 'none', label: '无' },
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
            label="PDF 解析"
            options={[
              { value: 'pdfjs', label: '原版页面' },
              { value: 'enhanced', label: '增强解析' },
            ]}
            value={state.pdfMode}
            disabled={state.pdfModeBusy}
            onChange={(value) => handlers.onPdfMode!(value as 'pdfjs' | 'enhanced')}
          />
          <p className="reader-setting-hint">
            {state.pdfMode === 'enhanced'
              ? '按书签把文字整理成章节，可调字号、朗读、批注，并显示插图、表格和公式。'
              : '保留原书版式；切到增强解析可像 EPUB 一样阅读（仅这本书，下次打开仍然有效）。'}
          </p>
        </>
      ) : null}
      {state.showFitRow && (
        <SegmentedRow
          label="图片适配"
          options={[
            { value: 'contain', label: '完整' },
            { value: 'width', label: '适宽' },
          ]}
          value={state.fit}
          onChange={(value) => handlers.onSetting({ fit: value as AppSettings['fit'] })}
        />
      )}
      {state.showDirectionRow && (
        <SegmentedRow
          label="翻页方向"
          options={[
            { value: 'ltr', label: '左→右' },
            { value: 'rtl', label: '右→左' },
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
        应用电纸书预设
      </Button>
      <p className="muted">白纸主题、分页、无翻页动画。屏幕刷新由设备控制。</p>
    </>
  );
}

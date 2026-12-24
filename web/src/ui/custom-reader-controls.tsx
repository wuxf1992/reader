import type { JSX } from 'react';
import type { AppSettings } from '../store/settings.ts';
import type { ChromeState, ChromeHandlers, SpeechBarState } from './reader-chrome.tsx';
import { Button, IconButton } from './toolkit.tsx';
import { Select } from './select.tsx';
import { ActionMenu } from './action-menu.tsx';
import { t, type MessageKey } from '../shared/i18n/index.ts';
import { TAP_ACTIONS, isLastMenuCell, tapActionLabel, tapZonePreset, type TapZoneGrid } from './tap-zones.ts';

/**
 * The read-aloud section.
 *
 * Which rows exist depends on the engine, and the dependency is stated rather
 * than hidden: pitch has no meaning for synthesised audio, a voice list is empty
 * for HTTP until the server answers, and "系统语音（原生）" does not exist in a
 * browser. A row that cannot do anything is omitted instead of shown disabled — a
 * disabled control tells the reader something is broken, and usually nothing is.
 */
export function SpeechSettings({ state, handlers }: { state: ChromeState; handlers: ChromeHandlers }): JSX.Element {
  if (state.speechUnavailable) {
    return <div className="notice">{t('reader.speech.unavailable')}</div>;
  }
  const RATE_PRESETS = [0.8, 1, 1.2, 1.5, 2];
  const rates = RATE_PRESETS.includes(state.ttsRate)
    ? RATE_PRESETS
    : [...RATE_PRESETS, state.ttsRate].sort((a, b) => a - b);
  return (
    <>
      <SpeechBar state={state.tts} chapterLabel={state.chapterLabel} handlers={handlers} />
      {/* The engine picker only appears when there is a choice to make. One
          engine is not a setting. */}
      {state.showEngineRow ? (
        <SelectRow
          label={t('reader.speech.engine')}
          options={state.engineOptions}
          value={state.ttsEngine}
          onChange={(value) => handlers.onSwitchEngine(value as AppSettings['ttsEngine'])}
        />
      ) : null}
      <div className="speech-rate">
        <SegmentedRow
          label={t('reader.speech.rate')}
          options={rates.map((value) => ({
            value: String(value),
            label: `${RATE_PRESETS.includes(value) ? value.toFixed(1) : value}×`,
          }))}
          value={String(state.ttsRate)}
          onChange={(value) => handlers.onSpeechSetting({ ttsRate: Number(value) })}
        />
      </div>
      {state.showVoiceRow ? (
        <SelectRow
          label={t('reader.speech.voice')}
          options={state.voices}
          value={state.ttsVoice}
          onChange={handlers.onVoice}
        />
      ) : null}
      <SegmentedRow
        label={t('reader.speech.chapterEnd')}
        options={[
          { value: 'auto', label: t('reader.speech.continue') },
          { value: 'stop', label: t('reader.speech.stop') },
        ]}
        value={state.ttsAutoAdvance ? 'auto' : 'stop'}
        onChange={(value) => handlers.onSpeechSetting({ ttsAutoAdvance: value === 'auto' })}
      />
      <details className="panel-fold">
        <summary>{t('custom.reader.pitchAndVolume')}</summary>
        {state.showPitchRow ? (
          <SliderRow
            label={t('reader.speech.pitch')}
            value={state.ttsPitch}
            min={0.5}
            max={2}
            step={0.1}
            format={(value) => value.toFixed(1)}
            onChange={(value) => handlers.onSpeechSetting({ ttsPitch: value })}
          />
        ) : null}
        <SliderRow
          label={t('reader.speech.volume')}
          value={state.ttsVolume}
          min={0}
          max={1}
          step={0.05}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(value) => handlers.onSpeechSetting({ ttsVolume: value })}
        />
      </details>
    </>
  );
}

/**
 * The read-aloud bar.
 *
 * A separate strip rather than a row inside the footer, for a reason that only
 * shows up in use: the footer is toggled off with the chrome, and a reader
 * listening to a book while walking wants to keep the controls reachable without
 * the header covering the text. The bar is therefore tied to the *engine's*
 * state, not to the chrome's.
 */
function SpeechBar({
  state,
  chapterLabel,
  handlers,
}: {
  state: SpeechBarState;
  chapterLabel: string;
  handlers: ChromeHandlers;
}): JSX.Element {
  const total = Math.max(0, state.sentenceTotal || state.total);
  const max = Math.max(0, total - 1);
  const value = Math.max(0, state.sentenceIndex >= 0 ? state.sentenceIndex : state.index);
  const playing = state.state === 'playing';
  return (
    <div className="tts-bar" data-state={state.state} role="group" aria-label={t('reader.speech.controls')}>
      <div className="tts-row tts-progress">
        <div className="tts-heading">
          <span className="tts-text" title={chapterLabel || state.label}>
            {chapterLabel || state.label}
          </span>
          <span className="tts-position">
            {t('reader.speech.position', { index: total ? Math.min(value + 1, total) : 0, total })}
          </span>
        </div>
        <input
          className="tts-range"
          type="range"
          min={0}
          max={max}
          step={1}
          value={value}
          aria-label={t('reader.speech.progress')}
          disabled={!state.active || total === 0}
          onInput={(event) => handlers.onSpeechScrub(Number((event.currentTarget as HTMLInputElement).value))}
        />
      </div>
      <div className="tts-row tts-controls">
        <IconButton
          label={t('reader.speech.restart')}
          title={t('reader.speech.restart')}
          icon="refresh"
          className="tts-restart"
          disabled={!state.active}
          onClick={handlers.onSpeakFromHere}
        />
        <div className="tts-transport">
          <IconButton
            label={t('reader.speech.previous')}
            icon="step-backward"
            disabled={!state.active}
            onClick={handlers.onSpeechPrevious}
          />
          <IconButton
            label={
              !state.active
                ? t('reader.speech.startHere')
                : playing
                  ? t('reader.speech.pause')
                  : t('reader.speech.resume')
            }
            icon={playing ? 'pause' : 'play'}
            className="tts-toggle"
            onClick={state.active ? handlers.onSpeechToggle : handlers.onSpeakFromHere}
          />
          <IconButton
            label={t('reader.speech.next')}
            icon="step-forward"
            disabled={!state.active}
            onClick={handlers.onSpeechNext}
          />
        </div>
        <IconButton
          label={t('reader.speech.stop')}
          title={t('reader.speech.stop')}
          icon="stop"
          className="tts-stop"
          disabled={!state.active}
          onClick={handlers.onStopSpeech}
        />
      </div>
    </div>
  );
}

export function SegmentedRow({
  label,
  options,
  value,
  onChange,
  disabled = false,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange(value: string): void;
  disabled?: boolean;
}): JSX.Element {
  return (
    <div className="field is-stacked">
      <label>{label}</label>
      <div className="segmented" role="group" aria-label={label}>
        {options.map((option) => (
          <button
            type="button"
            key={option.value}
            aria-pressed={option.value === value}
            disabled={disabled}
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        ))}
      </div>
    </div>
  );
}

const TAP_CELL_NAMES = [
  'reader.tapZones.cell.topLeft',
  'reader.tapZones.cell.top',
  'reader.tapZones.cell.topRight',
  'reader.tapZones.cell.left',
  'reader.tapZones.cell.center',
  'reader.tapZones.cell.right',
  'reader.tapZones.cell.bottomLeft',
  'reader.tapZones.cell.bottom',
  'reader.tapZones.cell.bottomRight',
] as const satisfies readonly MessageKey[];

/**
 * 点击区域设置: the page as nine cells, each a menu of what a tap there does.
 *
 * Drawn as a small page rather than a list of nine selects, because the question
 * the reader is answering is spatial — "what happens when my thumb lands *there*" —
 * and a list makes them translate every row back into a position. The last 菜单
 * cell cannot be changed to anything else (the menu says why): without one the
 * bars, and this panel, could not be reached again by a tap.
 */
export function TapZoneEditor({
  grid,
  onChange,
}: {
  grid: TapZoneGrid;
  onChange(grid: TapZoneGrid): void;
}): JSX.Element {
  const set = (index: number, action: TapZoneGrid[number]) => {
    const next = [...grid];
    next[index] = action;
    onChange(next);
  };
  const mirrored = grid.map((_, index) => grid[index - (index % 3) + (2 - (index % 3))]!);
  const isDefault = grid.every((action, index) => action === tapZonePreset('standard')[index]);
  return (
    <section className="tap-zones" aria-label={t('reader.tapZones.label')}>
      <div className="tap-zones-head">
        <span className="tap-zones-title">{t('reader.tapZones.title')}</span>
        <Button className="tap-zones-action" onClick={() => onChange(mirrored)}>
          {t('reader.tapZones.mirror')}
        </Button>
        <Button className="tap-zones-action" disabled={isDefault} onClick={() => onChange(tapZonePreset('standard'))}>
          {t('reader.tapZones.reset')}
        </Button>
      </div>
      <div className="tap-zones-grid">
        {grid.map((action, index) => {
          const locked = isLastMenuCell(grid, index);
          const name = t(TAP_CELL_NAMES[index]!);
          return (
            <ActionMenu
              key={index}
              className={`tap-zone-cell is-${action}`}
              label={t('reader.tapZones.cellLabel', { cell: name, action: tapActionLabel(action) })}
              title={t('reader.tapZones.cellTitle', { cell: name })}
              icon={TAP_ACTIONS.find((item) => item.value === action)?.icon ?? 'close'}
              text={tapActionLabel(action)}
              items={TAP_ACTIONS.map((item) => ({
                label: item.label,
                checked: item.value === action,
                disabled: locked && item.value !== 'menu',
                ...(locked && item.value !== 'menu' ? { description: t('reader.tapZones.keepMenu') } : {}),
                onSelect: () => set(index, item.value),
              }))}
            />
          );
        })}
      </div>
      <p className="muted">{t('reader.tapZones.hint')}</p>
    </section>
  );
}

export function SliderRow({
  label,
  value,
  min,
  max,
  step,
  format,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  format(value: number): string;
  onChange(value: number): void;
}): JSX.Element {
  return (
    <div className="field field-slider">
      <label>{label}</label>
      <input
        type="range"
        aria-label={label}
        aria-valuetext={format(value)}
        min={min}
        max={max}
        step={step}
        value={value}
        onInput={(event) => onChange(Number((event.currentTarget as HTMLInputElement).value))}
      />
      <output className="field-value" aria-hidden="true">
        {format(value)}
      </output>
    </div>
  );
}

/** A labelled native select, for the lists that outgrow a segmented control. */
export function SelectRow({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: Array<{ value: string; label: string }>;
  value: string;
  onChange(value: string): void;
}): JSX.Element {
  return (
    <div className="field">
      <label>{label}</label>
      <Select
        aria-label={label}
        value={value}
        onChange={(event) => onChange((event.currentTarget as HTMLSelectElement).value)}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </div>
  );
}

export const LINE_HEIGHT_LADDER = ['inherit', '1.4', '1.6', '1.8', '2.1'];

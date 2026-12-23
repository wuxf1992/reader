// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { initI18n, setLocalePreference, t } from '../src/shared/i18n/index.ts';
import { findTvOutput } from '../src/features/video/tv-output.ts';
import { liveText, usePlaybackMessage } from '../src/features/video/use-playback-message.ts';

const root = document.createElement('div');
afterEach(async () => {
  await act(async () => render(null, root));
  await setLocalePreference('zh-CN');
});

it('keeps plugin output lookup independent of the interface language', async () => {
  const page = {
    outputs: [
      { title: '来源状态', text: 'status', format: 'json' as const },
      { title: '直播偏好', text: 'prefs', format: 'json' as const },
    ],
  };
  await setLocalePreference('en');
  expect(findTvOutput(page, 'status')?.text).toBe('status');
  expect(findTvOutput(page, 'preferences')?.text).toBe('prefs');
  expect(
    findTvOutput({ outputs: [{ title: 'Live subscription', text: 'url', format: 'json' }] }, 'subscription')?.text,
  ).toBe('url');
  expect(findTvOutput(undefined, 'probe')).toBeUndefined();
});

it('rewords generated playback feedback while preserving external errors', async () => {
  await initI18n();
  await setLocalePreference('zh-CN');
  function Feedback() {
    const [generated] = usePlaybackMessage(liveText(() => t('customMedia.bufferingTimedOutRetrySwitchLines')));
    const [external] = usePlaybackMessage('External failure 503');
    return (
      <p>
        {generated}
        <span>{external}</span>
      </p>
    );
  }
  await act(async () => render(<Feedback />, root));
  expect(root.textContent).toContain('缓冲超时');
  await act(async () => setLocalePreference('en'));
  expect(root.textContent).toContain('Buffering timed out');
  expect(root.textContent).toContain('External failure 503');
  expect(root.textContent).not.toContain('缓冲');
});

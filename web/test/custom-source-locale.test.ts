// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest';
import { setLocalePreference } from '../src/shared/i18n/index.ts';
import { BRIDGE_CHANNEL_LABELS, extractExtensionSearchView } from '../src/features/sources/source-search-bridge.ts';
import type { ExtensionPage } from '../src/api/sources.ts';

afterEach(async () => {
  await setLocalePreference('zh-CN');
});

it('updates channel labels on language switches while retaining plugin pagination protocol labels', async () => {
  await setLocalePreference('zh-CN');
  expect(BRIDGE_CHANNEL_LABELS.novel).toBe('小说');
  await setLocalePreference('en');
  expect(BRIDGE_CHANNEL_LABELS.novel).toBe('Novels');
  const form = { id: 'episodes', title: 'Episodes', submit: '下一页', fields: [] };
  const page: ExtensionPage = {
    title: 'Test',
    forms: [],
    sections: [{ title: 'Result', items: [{ title: 'Pages', forms: [form] }] }],
  };
  expect(extractExtensionSearchView(page, '').paginationForms).toEqual([form]);
});

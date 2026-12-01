// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { ReaderView } from '../src/ui/reader-view.ts';
import { ReaderScreen } from '../src/ui/reader-screen.tsx';
import type { BookDoc } from '../src/formats/types.ts';
import { AiCompanionSheet, type CompanionData, type CompanionEntity } from '../src/ui/ai-companion.tsx';
import { computeForceLayout } from '../src/ui/character-graph.tsx';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    x: left,
    y: top,
    toJSON() {
      return this;
    },
  } as DOMRect;
}

function makeDoc(html: string): BookDoc {
  return {
    format: 'epub',
    layout: 'reflowable',
    render: 'reflowable',
    direction: 'ltr',
    toc: [],
    orderedByBook: true,
    styles: [],
    resources: new Map(),
    sections: [{ id: 'ch1', label: '第一章', depth: 0, html }],
  };
}

it('uses the active chapter for the glossary and discards late results after returning to an earlier chapter', async () => {
  vi.useFakeTimers();
  try {
    const pending: Array<
      (response: { items: Array<Pick<CompanionEntity, 'category' | 'name' | 'aliases'>>; uptoSeq: number }) => void
    > = [];
    const aiGlossary = vi.fn(
      (_bookId: string, _input: { sectionIndex: number }) => new Promise((resolve) => pending.push(resolve)),
    );
    const paintGlossary = vi.fn();
    const screen = Object.create(ReaderScreen.prototype);
    Object.assign(screen, {
      book: { id: 'fixture-book' },
      chrome: { currentSectionId: '', chapterIndex: 0, aiCompanionAvailable: true },
      options: { api: { aiGlossary } },
      view: { paintGlossary },
      viewEpoch: 1,
      loadingToken: 1,
      activeGlossaryKey: null,
      readingTime: { activity() {} },
      paintNotes() {},
      bookmarksHere: () => [],
      startPrefetch() {},
      recordSpeechAnchor() {},
      patch(values: object) {
        Object.assign(this.chrome, values);
      },
    });
    screen.onPosition({ sectionId: 'chapter-3', chapterPosition: 2, locator: 'chapter-3' });
    // onChapterChange also updates the section ID before onPosition runs.
    screen.chrome.currentSectionId = 'chapter-1';
    screen.onPosition({ sectionId: 'chapter-1', chapterPosition: 0, locator: 'chapter-1' });
    expect(aiGlossary.mock.calls).toEqual([
      ['fixture-book', { sectionIndex: 2 }],
      ['fixture-book', { sectionIndex: 0 }],
    ]);
    pending[1]!({ items: [{ category: 'term', name: '第一章人物', aliases: [] }], uptoSeq: 0 });
    await Promise.resolve();
    pending[0]!({ items: [{ category: 'term', name: '第三章剧透', aliases: [] }], uptoSeq: 2 });
    await Promise.resolve();
    expect(paintGlossary).toHaveBeenLastCalledWith([expect.objectContaining({ label: '第一章人物' })]);
  } finally {
    vi.useRealTimers();
  }
});

describe('ReaderView E2E: Shadow DOM chapterText, TTS anchor & highlight', () => {
  it('extracts chapterText through Shadow DOM while skipping style and reader-mark overlays', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const view = new ReaderView({
      container,
      doc: makeDoc('<p>第一段正文，包含<em>重点</em>词语。</p><p>第二段正文在这里。</p>'),
    });
    await view.open(0, 0);

    // Light DOM textContent is empty because content lives inside Shadow DOM,
    // which was the root cause of "当前章节没有可总结的正文".
    expect(container.textContent?.trim() || '').toBe('');

    // Add a glossary overlay button inside shadow flow to ensure it is skipped.
    const host = container.querySelector('book-content') as HTMLElement & { flow: HTMLElement };
    const overlay = document.createElement('button');
    overlay.dataset['readerMark'] = 'glossary';
    overlay.textContent = '不应被提取的覆盖层';
    host.flow.append(overlay);

    const extracted = view.chapterText();
    expect(extracted).toContain('第一段正文，包含重点词语。');
    expect(extracted).toContain('第二段正文在这里。');
    expect(extracted).not.toContain('不应被提取的覆盖层');

    view.dispose();
    container.remove();
  });

  it.each([
    ['epub', 'scroll'],
    ['txt', 'paged'],
  ] as const)(
    'picks the visible sentence in %s %s mode and paints multi-rect speech highlights',
    async (format, mode) => {
      const container = document.createElement('div');
      document.body.append(container);
      const view = new ReaderView({
        container,
        doc: { ...makeDoc('<p>第一句在顶部。</p><p>第二句在当前屏幕。</p><p>第三句在下面。</p>'), format },
      });
      await view.open(0, 0);
      view.applySettings({ mode });

      const host = container.querySelector('book-content') as HTMLElement & { flow: HTMLElement };
      // Simulate scroll mode where host (the viewport scroller) is at top=48..648,
      // while host.flow (the full chapter) has been scrolled up to top=-952.
      host.getBoundingClientRect = () => makeRect(0, 48, 400, 600);
      host.flow.getBoundingClientRect = () => makeRect(0, -952, 400, 2000);

      // Mock Range geometry per sentence text.
      const origCreateRange = document.createRange.bind(document);
      const spyRange = vi.spyOn(document, 'createRange').mockImplementation(() => {
        const r = origCreateRange();
        const rectFor = (): DOMRect => {
          const txt = r.toString();
          if (txt.includes('第一句')) return makeRect(20, -900, 200, 24);
          if (txt.includes('第二句')) return makeRect(20, 120, 240, 24);
          return makeRect(20, 420, 220, 24);
        };
        r.getBoundingClientRect = () => rectFor();
        r.getClientRects = () => {
          const main = rectFor();
          return [main, makeRect(main.left, main.top + 28, main.width / 2, 24)] as unknown as DOMRectList;
        };
        return r;
      });

      const anchor = view.speechAnchor();
      expect(anchor).not.toBeNull();
      expect(anchor?.text).toBe('第二句在当前屏幕。');

      // Highlight the anchored chunk and verify multiple line overlays are painted with data-reader-mark="speech".
      view.highlightSpokenChunk(anchor);
      const marks = host.flow.querySelectorAll('[data-reader-mark="speech"]');
      expect(marks.length).toBe(2);
      expect(marks[0]?.className).toBe('reader-speech-highlight');

      // Clear removes all painted overlays.
      view.clearSpeechHighlight();
      expect(host.flow.querySelectorAll('[data-reader-mark="speech"]').length).toBe(0);

      spyRange.mockRestore();
      view.dispose();
      container.remove();
    },
  );

  it('picks the sentence on the current column in paged mode', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const view = new ReaderView({
      container,
      doc: makeDoc('<p>第一页的句子。</p><p>第二页的句子。</p>'),
    });
    await view.open(0, 0);
    view.applySettings({ mode: 'paged' });

    const host = container.querySelector('book-content') as HTMLElement & { flow: HTMLElement };
    host.flow.getBoundingClientRect = () => makeRect(0, 0, 400, 600);

    const origCreateRange = document.createRange.bind(document);
    const spyRange = vi.spyOn(document, 'createRange').mockImplementation(() => {
      const r = origCreateRange();
      const rectFor = (): DOMRect => {
        const txt = r.toString();
        if (txt.includes('第一页')) return makeRect(-380, 40, 320, 24);
        return makeRect(24, 40, 320, 24);
      };
      r.getBoundingClientRect = () => rectFor();
      r.getClientRects = () => [rectFor()] as unknown as DOMRectList;
      return r;
    });

    const anchor = view.speechAnchor();
    expect(anchor?.text).toBe('第二页的句子。');

    spyRange.mockRestore();
    view.dispose();
    container.remove();
  });
});

describe('AiCompanionSheet E2E: tabs, backfill button visibility, and character graph', () => {
  function sampleData(overrides: Partial<CompanionData> = {}): CompanionData {
    return {
      bookId: 'b1',
      title: '测试书',
      uptoSeq: 1,
      chapterTitle: '第二章',
      totalChapters: 20,
      coveredChapters: 2,
      newlyExtracted: 0,
      recap: '前两章的防剧透前情提要。',
      recapCached: true,
      entities: [
        {
          name: '林远',
          category: 'character',
          aliases: ['小林'],
          role: '主角',
          note: '调查古镜的年轻人',
          firstSeenSeq: 0,
          lastSeenSeq: 1,
          mentions: 2,
          timeline: [{ seq: 0, note: '出场' }],
        },
        {
          name: '苏晴',
          category: 'character',
          aliases: [],
          role: '搭档',
          note: '档案管理员',
          firstSeenSeq: 1,
          lastSeenSeq: 1,
          mentions: 1,
          timeline: [{ seq: 1, note: '协助调查' }],
        },
      ],
      relations: [
        {
          from: '林远',
          to: '苏晴',
          label: '搭档',
          firstSeenSeq: 1,
          lastSeenSeq: 1,
          history: [{ seq: 1, label: '搭档' }],
        },
      ],
      openThreads: ['古镜为何在雨夜发光？'],
      ...overrides,
    };
  }

  it('hides backfill button on chapter 2 and shows underline tabs + interactive graph', async () => {
    const load = vi.fn(async () => sampleData({ uptoSeq: 1, coveredChapters: 2 }));
    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<AiCompanionSheet load={load} onClose={() => undefined} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(host.textContent).toContain('已缓存 2/2 章记忆');
    expect(host.textContent).not.toContain('补提更早未缓存章节');

    // Tabs use role="tab" with .ai-companion-tab (underline style).
    const tabs = [...host.querySelectorAll('[role="tab"]')];
    expect(tabs.length).toBe(3);
    expect(tabs[0]?.className).toContain('ai-companion-tab');

    // Switch to character graph tab and verify SVG graph renders.
    await act(async () => {
      (tabs[1] as HTMLButtonElement).click();
    });
    expect(host.querySelector('svg[aria-label="人物关系图谱"]')).not.toBeNull();

    await act(async () => root.unmount());
    host.remove();
  });

  it('supports single-batch and one-click auto-backfill until all earlier chapters are cached', async () => {
    const load = vi
      .fn<(opts: { window: number; backfill?: boolean; generateRecap?: boolean }) => Promise<CompanionData>>()
      .mockResolvedValueOnce(
        sampleData({
          uptoSeq: 19,
          coveredChapters: 8,
          uncachedChapters: 12,
          hasMoreBackfill: true,
          newlyExtracted: 8,
          chapterTitle: '第二十章',
        }),
      )
      .mockResolvedValueOnce(
        sampleData({
          uptoSeq: 19,
          coveredChapters: 16,
          uncachedChapters: 4,
          hasMoreBackfill: true,
          newlyExtracted: 8,
          recap: '',
          chapterTitle: '第二十章',
        }),
      )
      .mockResolvedValueOnce(
        sampleData({
          uptoSeq: 19,
          coveredChapters: 20,
          uncachedChapters: 0,
          hasMoreBackfill: false,
          newlyExtracted: 4,
          recap: '',
          chapterTitle: '第二十章',
        }),
      );

    const host = document.createElement('div');
    document.body.append(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(<AiCompanionSheet load={load} onClose={() => undefined} />);
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(load).toHaveBeenNthCalledWith(1, { window: 8 });
    expect([...host.querySelectorAll('button')].some((b) => b.textContent?.includes('补提 8 章'))).toBe(true);
    const autoBtn = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('一键补全（剩余 12 章）'));
    expect(autoBtn).toBeTruthy();

    // One-click backfill runs both remaining batches automatically and preserves initial recap
    await act(async () => {
      autoBtn!.click();
    });
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(load).toHaveBeenCalledTimes(3);
    expect(load).toHaveBeenNthCalledWith(2, { window: 8, backfill: true, generateRecap: false });
    expect(load).toHaveBeenNthCalledWith(3, { window: 8, backfill: true, generateRecap: false });
    expect(host.textContent).toContain('前两章的防剧透前情提要。');
    expect(host.textContent).toContain('已缓存 20/20 章记忆');
    expect(host.textContent).not.toContain('补提');
    expect(host.textContent).not.toContain('一键补全');

    await act(async () => root.unmount());
    host.remove();
  });

  it('lays out 4, 8, and 14 characters in 2D without collinear piling or overlapping nodes', () => {
    for (const count of [4, 8, 14]) {
      const entities: CompanionEntity[] = Array.from({ length: count }, (_, idx) => ({
        name: `角色${idx + 1}`,
        category: 'character',
        aliases: [],
        role: idx === 0 ? '主角' : '配角',
        note: '出场',
        firstSeenSeq: 0,
        lastSeenSeq: 1,
        mentions: count - idx,
        timeline: [{ seq: 0, note: '出场' }],
      }));
      const relations = entities.slice(1).map((e) => ({
        from: entities[0]!.name,
        to: e.name,
        label: '同伴',
        firstSeenSeq: 0,
        lastSeenSeq: 1,
        history: [{ seq: 0, label: '同伴' }],
      }));

      const laid = computeForceLayout(entities, relations);
      expect(laid.length).toBe(count);

      // Must span both X and Y (never collapsed onto a single line)
      const xs = laid.map((n) => n.x);
      const ys = laid.map((n) => n.y);
      expect(Math.max(...xs) - Math.min(...xs)).toBeGreaterThan(120);
      expect(Math.max(...ys) - Math.min(...ys)).toBeGreaterThan(100);

      // Must not overlap any pair of circles
      for (let i = 0; i < laid.length; i += 1) {
        const a = laid[i]!;
        expect(a.x).toBeGreaterThanOrEqual(50);
        expect(a.x).toBeLessThanOrEqual(590);
        expect(a.y).toBeGreaterThanOrEqual(50);
        expect(a.y).toBeLessThanOrEqual(350);
        for (let j = i + 1; j < laid.length; j += 1) {
          const b = laid[j]!;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          expect(dist).toBeGreaterThanOrEqual(a.r + b.r + 16);
        }
      }
    }
  });
});

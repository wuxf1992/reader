import type { BookContent } from '../api/types.ts';
import type { BookDoc } from '../formats/types.ts';
import { windowIndexOf, type StagedDoc } from '../formats/windowed.ts';
import { shouldPrefetch } from '../render/prefetch.ts';
import type { Position } from './reader-view.ts';
import { renditionRef } from './rendition.ts';

interface WarmRequest {
  position: Position;
  content: BookContent;
  sections: BookDoc['sections'];
  staged: StagedDoc;
  windowOffset: number;
  sectionCount: number;
  chapterCount: number;
  token: number;
  epoch: number;
  current(): boolean;
  busy(): boolean;
  online(): Promise<boolean>;
  cached(ref: string): Promise<Uint8Array | null>;
  readWindow(group: number, signal: AbortSignal): Promise<BookContent>;
}

/** One speculative task per reading view. A foreground turn always owns its own load. */
export class ChapterWarmer {
  private run?: AbortController;
  private key = '';

  stop(): void {
    this.run?.abort();
    delete this.run;
    this.key = '';
  }

  warm(request: WarmRequest): void {
    const { position, content, token, epoch } = request;
    const nearEnd =
      (position.chapterPages > 1 && position.chapterPages - position.pageInChapter <= 2) || position.within >= 0.7;
    const key = [token, epoch, content.group ?? 0, position.chapterPosition, nearEnd].join(':');
    if (key === this.key) return;
    this.stop();
    this.key = key;
    const run = (this.run = new AbortController());
    void this.load(request, nearEnd, run.signal)
      .catch(() => {
        // A foreground turn reports errors. A failed warm may retry on the next position change.
        if (this.run === run) this.key = '';
      })
      .finally(() => {
        if (this.run === run) delete this.run;
      });
  }

  private async load(req: WarmRequest, nearEnd: boolean, signal: AbortSignal): Promise<void> {
    const { position, content, staged, sections, sectionCount } = req;
    const local = position.chapterPosition - req.windowOffset;
    const current = () => !signal.aborted && req.current() && !document.hidden;
    const canFetch = async () =>
      nearEnd && current() && !req.busy() && shouldPrefetch() && (await req.online()) && current() && !req.busy();

    const loadSection = async (index: number, forward: boolean) => {
      const section = sections[index];
      const item = content.items[index];
      if (!section || !item || section.html !== undefined || section.image !== undefined) return;
      const hit = await req.cached(renditionRef(item));
      if (!current()) return;
      if (hit || (forward && (await canFetch()))) {
        if (current()) await staged.loadSection(index);
      }
    };

    if (local + 1 < sectionCount) {
      await loadSection(local + 1, true);
    } else if (position.chapterPosition + 1 < req.chapterCount && (await canFetch()) && current()) {
      await req.readWindow(windowIndexOf(content, position.chapterPosition + 1), signal);
    }
    if (current() && local > 0 && local - 1 < sectionCount) await loadSection(local - 1, false);
  }
}

import type { BookShadowHost } from './shadow.ts';
import { paginateLines, type TextLine, type TextPage } from './line-pages.ts';
import { textNodes } from './text-anchor.ts';

export class TextPagination {
  private cache: TextPage[] | null = null;
  private lines: (TextLine & { node: Text })[] = [];
  constructor(private readonly host: BookShadowHost) {}

  invalidate(): void {
    this.cache = null;
    this.lines = [];
    this.host.flow.style.removeProperty('padding-bottom');
    this.host.style.removeProperty('clip-path');
  }

  lineBoxes() {
    const lines: (TextLine & { node: Text })[] = [];
    const flow = this.host.flow;
    const hostTop = this.host.getBoundingClientRect().top;
    const scrollTop = this.host.scrollTop;
    const root = flow.firstElementChild;
    if (!root) return lines;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      if (!node.textContent?.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const rect of typeof range.getClientRects === 'function' ? range.getClientRects() : []) {
        if (rect.width > 0 && rect.height > 0) {
          const line = { top: rect.top - hostTop + scrollTop, bottom: rect.bottom - hostTop + scrollTop };
          lines.push({ ...line, node: node as Text });
        }
      }
    }
    return lines;
  }

  pages(): TextPage[] | null {
    if (this.cache) return this.cache;
    this.lines = this.lineBoxes();
    const height = this.host.clientHeight;
    const pages = paginateLines(this.lines, height);
    if (!pages.length) return null;
    this.cache = pages;
    const flow = this.host.flow;
    const naturalBottom =
      flow.getBoundingClientRect().bottom - this.host.getBoundingClientRect().top + this.host.scrollTop;
    const extra = Math.max(0, pages.at(-1)!.offset + height + 1 - naturalBottom);
    if (extra > 0) {
      const padding = Number.parseFloat(getComputedStyle(flow).paddingBottom) || 0;
      // The last short page must be reachable without the browser clamping backwards.
      flow.style.paddingBottom = `${padding + extra}px`;
    }
    return pages;
  }

  anchor(page: TextPage | undefined): Range | null {
    if (!page || page.offset === 0) return null;
    const line = this.lines.find((l) => l.top >= page.offset - 0.5);
    return line ? this.rangeAtLine(line) : null;
  }

  private rangeAtLine(line: { node: Text; top: number }): Range | null {
    const range = document.createRange();
    const hostTop = this.host.getBoundingClientRect().top;
    let low = 0,
      high = line.node.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      range.setStart(line.node, mid);
      range.setEnd(line.node, mid + 1);
      const rect = [...range.getClientRects()].find((r) => r.width > 0 && r.height > 0);
      const bottom = rect ? rect.bottom - hostTop + this.host.scrollTop : -Infinity;
      if (bottom > line.top + 0.5) high = mid;
      else low = mid + 1;
    }
    if (low >= line.node.length) return null;
    range.setStart(line.node, low);
    range.setEnd(line.node, low + 1);
    return range;
  }

  leadingTextRange(): Range | null {
    const box = this.host.getBoundingClientRect();
    if (box.width <= 0 || box.height <= 0) return null;
    for (const node of textNodes(this.host.flow)) {
      const range = document.createRange();
      range.selectNodeContents(node);
      const rect = [...range.getClientRects()].find(
        (r) =>
          r.width > 0 &&
          r.height > 0 &&
          r.bottom > box.top + 1 &&
          r.top < box.bottom &&
          r.right > box.left &&
          r.left < box.right,
      );
      if (rect) return this.rangeAtLine({ node, top: rect.top - box.top + this.host.scrollTop });
    }
    return null;
  }
}

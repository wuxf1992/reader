import { rubberBand, settleDuration } from './custom-page-motion.ts';
import type { BookShadowHost } from './shadow.ts';
import type { TextPage } from './line-pages.ts';

export class PageDrag {
  constructor(
    private readonly container: HTMLElement,
    private readonly host: BookShadowHost,
    private readonly screenOffset: (target: number) => number,
    private readonly textPages: () => TextPage[] | null,
  ) {}

  private drag: {
    overlay: HTMLDivElement;
    current: HTMLDivElement;
    preview: HTMLDivElement | null;
    spare: HTMLDivElement | null;
    frame: number | null;
    pendingX: number;
    width: number;
    height: number;
    total: number;
    stride: number;
    usesColumns: boolean;
    page: number;
    neighbour: number;
    x: number;
    settling: false | 'cancel' | 'turn';
  } | null = null;

  get active() {
    return this.drag !== null;
  }
  get cancelling() {
    return this.drag?.settling === 'cancel';
  }

  private hostFrameBox(): { left: string; top: string; width: string; height: string } {
    const parent = this.container.getBoundingClientRect(),
      page = this.host.getBoundingClientRect();
    const scaleX = this.container.offsetWidth > 0 ? parent.width / this.container.offsetWidth : 1;
    const scaleY = this.container.offsetHeight > 0 ? parent.height / this.container.offsetHeight : 1;
    return {
      left: `${(page.left - parent.left) / scaleX - this.container.clientLeft + this.container.scrollLeft}px`,
      top: `${(page.top - parent.top) / scaleY - this.container.clientTop + this.container.scrollTop}px`,
      width: `${page.width / scaleX}px`,
      height: `${page.height / scaleY}px`,
    };
  }

  snapshotPage(
    className: string,
    box: { left: string; top: string; width: string; height: string } = this.hostFrameBox(),
    mount: HTMLElement | null = this.container,
  ): HTMLDivElement {
    const frame = document.createElement('div');
    for (const attribute of this.host.attributes) {
      if (!['class', 'style', 'data-animating', 'id'].includes(attribute.name))
        frame.setAttribute(attribute.name, attribute.value);
    }
    frame.className = className;
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('inert', '');
    frame.style.cssText = this.host.style.cssText;
    Object.assign(frame.style, box);
    const shadow = frame.attachShadow({ mode: 'open' });
    shadow.append(...[...this.host.shadow.childNodes].map((node) => node.cloneNode(true)));
    if (mount) {
      mount.append(frame);
      frame.scrollTop = this.host.scrollTop;
      const flow = shadow.querySelector<HTMLElement>('.book-flow');
      if (flow) flow.scrollLeft = this.host.flow.scrollLeft;
    }
    return frame;
  }

  begin(usesColumns: boolean, total: number, stride: number, page: number): boolean {
    // Batch all layout reads before mutating the DOM to avoid layout thrashing.
    const width = this.host.clientWidth;
    if (width <= 0) return false;
    const height = this.host.clientHeight;
    const scrollTop = this.host.scrollTop;
    const scrollLeft = this.host.flow.scrollLeft;
    const box = this.hostFrameBox();
    const overlay = document.createElement('div');
    overlay.className = 'reader-page-drag';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.setAttribute('inert', '');
    Object.assign(overlay.style, box);
    const current = this.snapshotPage(
      'reader-page-snapshot',
      { left: '0', top: '0', width: box.width, height: box.height },
      null,
    );
    current.style.willChange = 'transform';
    overlay.append(current);
    this.container.append(overlay);
    current.scrollTop = scrollTop;
    current.shadowRoot!.querySelector<HTMLElement>('.book-flow')!.scrollLeft = scrollLeft;
    this.drag = {
      overlay,
      current,
      preview: null,
      spare: null,
      frame: null,
      pendingX: 0,
      width,
      height,
      total,
      stride,
      usesColumns,
      page,
      neighbour: 0,
      x: 0,
      settling: false,
    };
    return true;
  }

  dragTo(deltaX: number, tracking = false): void {
    const drag = this.drag;
    if (!drag || drag.settling) return;
    // Render pickup and release synchronously. Between them only the latest
    // touch sample can be displayed by the next refresh.
    if (tracking && drag.neighbour && typeof requestAnimationFrame === 'function') {
      drag.pendingX = deltaX;
      if (drag.frame === null) {
        drag.frame = requestAnimationFrame(() => {
          drag.frame = null;
          if (this.drag === drag) this.dragTo(drag.pendingX);
        });
      }
      return;
    }
    if (drag.frame !== null) {
      cancelAnimationFrame(drag.frame);
      drag.frame = null;
    }
    const neighbour = deltaX < 0 ? 1 : deltaX > 0 ? -1 : drag.neighbour;
    if (neighbour !== 0 && neighbour !== drag.neighbour) {
      if (drag.preview) {
        drag.spare = drag.preview;
        drag.preview.remove();
      }
      drag.preview = null;
      drag.neighbour = neighbour;
      const target = drag.page + neighbour;
      // shortcut: previews stay within a chapter; extend them when adjacent chapters are preloaded.
      if (target >= 0 && target < drag.total) {
        // A reversal reuses the same chapter shadow tree at a new offset.
        const preview =
          drag.spare ??
          this.snapshotPage(
            'reader-page-snapshot',
            { left: '0', top: '0', width: drag.overlay.style.width, height: drag.overlay.style.height },
            null,
          );
        drag.spare = null;
        preview.style.clipPath = this.host.style.clipPath;
        preview.style.willChange = 'transform';
        drag.overlay.prepend(preview);
        if (drag.usesColumns)
          preview.shadowRoot!.querySelector<HTMLElement>('.book-flow')!.scrollLeft = target * drag.stride;
        else {
          preview.scrollTop = this.screenOffset(target);
          const slice = this.textPages()?.[target];
          if (slice) preview.style.clipPath = `inset(0 0 ${Math.max(0, drag.height - slice.visibleHeight)}px 0)`;
        }
        drag.preview = preview;
      }
    }
    const x = drag.preview ? Math.max(-drag.width, Math.min(drag.width, deltaX)) : rubberBand(deltaX, drag.width);
    drag.x = x;
    drag.current.style.transform = `translate3d(${x}px, 0, 0)`;
    if (drag.preview) drag.preview.style.transform = `translate3d(${x + drag.neighbour * drag.width}px, 0, 0)`;
  }

  async endDrag(direction: 'next' | 'previous' | null, velocityX = 0): Promise<boolean> {
    const drag = this.drag;
    if (!drag || drag.settling) return false;
    drag.settling = direction ? 'turn' : 'cancel';
    const targetNeighbour = direction === 'next' ? 1 : direction === 'previous' ? -1 : 0;
    const x =
      direction && drag.preview && drag.neighbour === targetNeighbour
        ? direction === 'next'
          ? -drag.width
          : drag.width
        : 0;
    const remaining = Math.abs(x - drag.x);
    const duration =
      direction && x !== 0
        ? settleDuration(remaining, drag.width, velocityX)
        : Math.round(135 + Math.min(1, remaining / drag.width) * 85);
    const frames = [drag.current, ...(drag.preview ? [drag.preview] : [])];
    await Promise.all(
      frames.map(async (frame, index) => {
        const transform = `translate3d(${x + (index ? drag.neighbour * drag.width : 0)}px, 0, 0)`;
        if (typeof frame.animate === 'function') {
          const from = frame.style.transform || `translate3d(${index ? drag.neighbour * drag.width : 0}px, 0, 0)`;
          const animation = frame.animate([{ transform: from }, { transform }], {
            duration,
            easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
            fill: 'forwards',
          });
          await animation.finished.catch(() => undefined);
        } else frame.style.transform = transform;
      }),
    );
    if (this.drag !== drag) return false;
    if (!direction) this.cancelDrag();
    return direction !== null;
  }

  cancelDrag(): void {
    const drag = this.drag;
    this.drag = null;
    if (!drag) return;
    if (drag.frame !== null) cancelAnimationFrame(drag.frame);
    for (const animation of drag.overlay.getAnimations?.({ subtree: true }) ?? []) animation.cancel();
    drag.overlay.remove();
  }
}

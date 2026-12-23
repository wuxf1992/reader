import { Notyf, NotyfEvent, type NotyfNotification } from 'notyf';
import 'notyf/notyf.min.css';
import '../styles/notifications.css';
import { subscribeLocale, t } from '../shared/i18n/index.ts';

export type NoticeKind = 'info' | 'success' | 'error' | 'loading';
export interface NoticeOptions {
  kind?: NoticeKind;
  duration?: number;
}
interface ActiveNotice {
  notification: NotyfNotification;
  node: HTMLElement;
  message: string;
  kind: NoticeKind;
}
const active = new Map<symbol, ActiveNotice>();
const pending = new Map<symbol, { timer: ReturnType<typeof setTimeout>; message: string; options: NoticeOptions }>();
let library: Notyf | undefined;
let container: HTMLElement | undefined;

function service(): Notyf {
  if (!library) {
    library = new Notyf({
      position: { x: 'center', y: 'bottom' },
      ripple: false,
      dismissible: true,
      types: ['info', 'success', 'error', 'loading'].map((type) => ({
        type,
        icon: false,
        background: 'var(--reader-surface)',
        className: 'global-notice',
      })),
    });
    container = document.querySelector<HTMLElement>('.notyf')!;

    container.setAttribute('aria-label', t('common.notice.region'));
    // Re-word the region and open close buttons on a language switch; the library lives as long as the page.
    subscribeLocale(() => {
      container?.setAttribute('aria-label', t('common.notice.region'));
      for (const notice of active.values()) {
        notice.node.querySelector('button')?.setAttribute('aria-label', t('common.notice.dismiss'));
      }
    });
    // Each toast already owns its live region. The duplicate announcer replays stale text after a locale change.
    document.querySelector('.notyf-announcer')?.remove();
  }
  placeNotifications();
  return library;
}

/** The one global host follows native dialogs into the top layer. */
export function placeNotifications(): void {
  if (!container) return;
  const target = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1) ?? document.body;
  if (container.parentElement !== target) target.append(container);
}

export function dismissNotice(id: symbol): void {
  clearTimeout(pending.get(id)?.timer);
  pending.delete(id);
  const current = active.get(id);
  if (!current) return;
  active.delete(id);
  library?.dismiss(current.notification);
  // Replacement and screen disposal should not leave overlapping exit cards.
  current.node.dispatchEvent(new Event('animationend'));
  current.node.dispatchEvent(new Event('webkitAnimationEnd'));
}

/** Plain text only: Notyf accepts HTML, whereas server/plugin messages are untrusted. */
export function notify(message: string, options: NoticeOptions = {}, id = Symbol('notice')): symbol {
  if (!message) {
    dismissNotice(id);
    return id;
  }
  if (options.kind === 'loading' && active.get(id)?.kind !== 'loading') {
    const waiting = pending.get(id);
    if (waiting) {
      waiting.message = message;
      waiting.options = options;
      return id;
    }
    dismissNotice(id);
    const notice = {
      message,
      options,
      timer: setTimeout(() => {
        pending.delete(id);
        showNotice(notice.message, notice.options, id);
      }, 100),
    };
    pending.set(id, notice);
    return id;
  }
  return showNotice(message, options, id);
}

function showNotice(message: string, options: NoticeOptions, id: symbol): symbol {
  const notyf = service(),
    kind = options.kind ?? 'info';
  for (const [key, notice] of active) {
    if (!notice.node.isConnected || notice.node.classList.contains('notyf__toast--disappear')) dismissNotice(key);
  }
  const current = active.get(id);
  if (current?.kind === kind && current.message === message) return id;
  if (current?.kind === 'loading' && kind === 'loading') {
    current.message = message;
    current.node.querySelector('.notyf__message')!.textContent = message;
    return id;
  }
  dismissNotice(id);
  if (active.size >= 3) dismissNotice(active.keys().next().value!);
  const escaped = document.createElement('span');
  escaped.textContent = message;
  const notification = notyf.open({
    type: kind,
    message: escaped.innerHTML,
    dismissible: kind !== 'loading',
    duration: kind === 'loading' ? 0 : (options.duration ?? Math.min(12_000, Math.max(6000, message.length * 100))),
  });
  const node = container!.lastElementChild as HTMLElement;
  node.dataset.kind = kind;
  const content = node.querySelector<HTMLElement>('.notyf__message')!;
  content.setAttribute('role', kind === 'error' ? 'alert' : 'status');
  content.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
  content.setAttribute('aria-atomic', 'true');
  const close = node.querySelector('button');
  if (close) {
    close.type = 'button';
    close.setAttribute('aria-label', t('common.notice.dismiss'));
  }
  active.set(id, { notification, node, message, kind });
  notification.on(NotyfEvent.Dismiss, () => dismissNotice(id));
  return id;
}

export function dismissAllNotices(): void {
  for (const id of pending.keys()) dismissNotice(id);
  for (const id of active.keys()) dismissNotice(id);
}

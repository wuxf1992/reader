import '../styles/pwa.css';
import '../styles/pwa-custom.css';
import { t } from '../shared/i18n/index.ts';

import { activatedUpdates, activatePwaUpdate, saveBeforeUpdate } from './custom-pwa-update.ts';
export { updatePwa } from './custom-pwa-update.ts';

/** Native shells and development builds keep their existing loading lifecycle. */
export function registerPwa(): void {
  if (
    !import.meta.env.PROD ||
    window.ReaderAndroid ||
    !window.isSecureContext ||
    !['http:', 'https:'].includes(location.protocol) ||
    !('serviceWorker' in navigator)
  )
    return;

  const base = new URL(import.meta.env.BASE_URL, document.baseURI);
  void navigator.serviceWorker
    .register(new URL('sw.js', base), {
      scope: base.pathname,
      updateViaCache: 'none',
    })
    .then((registration) => watchPwaUpdates(registration))
    .catch((error: unknown) => {
      // PWA availability must not prevent ordinary online reading.
      console.warn(t('common.update.registerFailed'), error);
    });
}

/** Keep activation opt-in, including when another tab activates the new worker. */
export function watchPwaUpdates(
  registration: ServiceWorkerRegistration,
  save: () => Promise<void> = saveBeforeUpdate,
  reload: () => void = () => location.reload(),
): () => void {
  const banner = document.createElement('aside');
  banner.className = 'pwa-update';
  banner.setAttribute('aria-label', t('common.update.label'));
  const message = document.createElement('span');
  message.setAttribute('role', 'status');
  message.textContent = t('common.update.ready');
  const button = document.createElement('button');
  button.className = 'button primary';
  button.type = 'button';
  button.textContent = t('common.update.now');
  banner.append(message, button);
  let updating = false;
  let reloaded = false;
  let installing: ServiceWorker | null = null;
  const show = () => {
    if (registration.waiting && navigator.serviceWorker.controller && !banner.isConnected) document.body.append(banner);
  };
  const finish = () => {
    if (reloaded) return;
    reloaded = true;
    reload();
  };
  const failed = () => {
    updating = false;
    button.disabled = false;
    button.removeAttribute('aria-busy');
    button.querySelector('.busy-spinner')?.remove();
    button.textContent = t('common.update.retry');
    message.textContent = t('common.update.failed');
  };
  const onControllerChange = () => {
    // First installation only claims the page; it is not an update.
    activatedUpdates.add(registration);
    if (!updating && banner.isConnected) message.textContent = t('common.update.activated');
  };
  button.addEventListener('click', () => {
    if (updating) return;
    updating = true;
    button.disabled = true;
    button.setAttribute('aria-busy', 'true');
    button.textContent = t('common.update.updating');
    const spinner = document.createElement('span');
    spinner.className = 'busy-spinner';
    spinner.setAttribute('aria-hidden', 'true');
    button.prepend(spinner);
    message.textContent = t('common.update.saving');
    void activatePwaUpdate(registration, async () => {
      await save();
      message.textContent = t('common.update.updating');
    }).then(finish, failed);
  });
  const onStateChange = () => show();
  const onUpdateFound = () => {
    installing?.removeEventListener('statechange', onStateChange);
    installing = registration.installing;
    installing?.addEventListener('statechange', onStateChange);
    show();
  };
  const check = () => {
    if (document.visibilityState !== 'visible') return;
    show();
    void registration.update().catch(() => {
      /* Offline: try again on return. */
    });
  };
  // Only changes after initial control represent upgrades of an existing page.
  let controlled = !!navigator.serviceWorker.controller;
  const controllerChange = () => {
    if (controlled) onControllerChange();
    controlled = true;
  };
  navigator.serviceWorker.addEventListener('controllerchange', controllerChange);
  registration.addEventListener('updatefound', onUpdateFound);
  document.addEventListener('visibilitychange', check);
  window.addEventListener('online', check);
  const interval = setInterval(check, 60 * 60 * 1000);
  onUpdateFound();
  return () => {
    clearInterval(interval);
    banner.remove();
    installing?.removeEventListener('statechange', onStateChange);
    registration.removeEventListener('updatefound', onUpdateFound);
    navigator.serviceWorker.removeEventListener('controllerchange', controllerChange);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('online', check);
  };
}

import '../styles/pwa.css';
import { t } from '../shared/i18n/index.ts';

const activatedUpdates = new WeakSet<ServiceWorkerRegistration>();

async function waitForUpdate<T>(task: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(message)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer!);
  }
}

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

async function saveBeforeUpdate(): Promise<void> {
  if (window.readerApp) await window.readerApp.saveBeforeUpdate();
  else await window.__readerFlush?.();
}

/** Both update controls save locally before allowing a worker to take over. */
async function activatePwaUpdate(registration: ServiceWorkerRegistration, save: () => Promise<void>): Promise<void> {
  await waitForUpdate(save(), 15000, t('custom.saveTimeout'));
  const worker = registration.waiting;
  if (!worker) return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timeout);
      navigator.serviceWorker.removeEventListener('controllerchange', changed);
    };
    const changed = () => {
      cleanup();
      resolve();
    };
    const timeout = setTimeout(() => {
      cleanup();
      reject(new Error(t('common.update.failed')));
    }, 15_000);
    navigator.serviceWorker.addEventListener('controllerchange', changed);
    try {
      worker.postMessage({ type: 'SKIP_WAITING' });
    } catch (error) {
      cleanup();
      reject(error);
    }
  });
}

/** A manual check can also wait for the new shell to finish downloading. */
export async function updatePwa(onStatus?: (message: string) => void): Promise<string> {
  if (window.ReaderAndroid) return t('custom.apk');
  if (!window.isSecureContext || !('serviceWorker' in navigator)) return t('custom.unsupported');
  onStatus?.(t('custom.connecting'));
  const registration = await waitForUpdate(
    navigator.serviceWorker.getRegistration(),
    10000,
    t('custom.connectTimeout'),
  );
  if (!registration) return t('custom.notReady');
  if (!registration.waiting) {
    if (!navigator.onLine) return t('custom.online');
    onStatus?.(t('custom.checkNew'));
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error(t('custom.checkTimeout'))), 60_000);
      void registration.update().then(
        () => {
          clearTimeout(timeout);
          resolve();
        },
        (error) => {
          clearTimeout(timeout);
          reject(error);
        },
      );
    });
    const worker = registration.installing;
    if (worker) {
      onStatus?.(t('custom.downloading'));
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          clearTimeout(timeout);
          worker.removeEventListener('statechange', changed);
        };
        const changed = () => {
          if (worker.state === 'installed' || worker.state === 'activated') {
            cleanup();
            resolve();
          } else if (worker.state === 'redundant') {
            cleanup();
            reject(new Error(t('custom.failed')));
          }
        };
        const timeout = setTimeout(() => {
          cleanup();
          reject(new Error(t('custom.incomplete')));
        }, 60_000);
        worker.addEventListener('statechange', changed);
        changed();
      });
    }
  }
  if (!registration.waiting && !activatedUpdates.has(registration)) return t('custom.latest');
  await activatePwaUpdate(registration, async () => {
    onStatus?.(t('common.update.saving'));
    await saveBeforeUpdate();
    onStatus?.(t('custom.activating'));
  });
  location.reload();
  return t('common.update.updating');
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

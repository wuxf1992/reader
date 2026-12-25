import '../styles/pwa-custom.css';
import { t } from '../shared/i18n/index.ts';

export const activatedUpdates = new WeakSet<ServiceWorkerRegistration>();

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

export async function saveBeforeUpdate(): Promise<void> {
  if (window.readerApp) await window.readerApp.saveBeforeUpdate();
  else await window.__readerFlush?.();
}

/** Both update controls save locally before allowing a worker to take over. */
export async function activatePwaUpdate(
  registration: ServiceWorkerRegistration,
  save: () => Promise<void>,
  onSaved?: () => void,
): Promise<void> {
  await waitForUpdate(save(), 15000, t('custom.saveTimeout'));
  onSaved?.();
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
  if (!registration.waiting && !activatedUpdates.has(registration)) {
    if (!navigator.onLine) return t('custom.online');
    onStatus?.(t('custom.checkNew'));
    await waitForUpdate(registration.update(), 60_000, t('custom.checkTimeout'));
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
  onStatus?.(t('common.update.saving'));
  await activatePwaUpdate(registration, saveBeforeUpdate, () => onStatus?.(t('custom.activating')));
  location.reload();
  return t('common.update.updating');
}

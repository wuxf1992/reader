import type { HttpResponse, Platform } from '../core/platform.ts';
import { ApiError } from './errors.ts';

export async function cachedCover(
  platform: Platform,
  key: string,
  assertCurrent: () => void,
  fetchCover: (etag: string | null) => Promise<HttpResponse>,
  onCached?: (bytes: Uint8Array) => void,
): Promise<Uint8Array> {
  let etag: string | null = null;
  let cached: Uint8Array | null = null;
  try {
    etag = await platform.kv.get(key);
    if (etag) cached = await platform.blobs.get(key + ':' + etag);
  } catch {
    /* A cache failure must not prevent downloading a cover. */
  }
  assertCurrent();
  // Display the account's saved image while its validator is checked in the background.
  if (cached?.byteLength) {
    onCached?.(cached);
    const offline = (await platform.connectivity()) === 'offline';
    assertCurrent();
    if (offline) return cached;
  }
  try {
    const response = await fetchCover(cached ? etag : null);
    assertCurrent();
    if (response.status === 304 && cached) return cached;
    const bytes = response.bytes ?? new Uint8Array();
    const nextEtag = response.headers.etag;
    if (nextEtag && bytes.byteLength) {
      try {
        // Publish the validator only after its matching image is durable.
        await platform.blobs.put(key + ':' + nextEtag, bytes);
        await platform.kv.set(key, nextEtag);
        if (etag && etag !== nextEtag) await platform.blobs.remove(key + ':' + etag);
      } catch {
        /* Storage quota/private browsing may disable persistence. */
      }
    }
    assertCurrent();
    return bytes;
  } catch (error) {
    assertCurrent();
    if (cached && error instanceof ApiError && (error.isConnectivity || error.kind === 'server')) return cached;
    throw error;
  }
}

import { useI18n } from '../shared/i18n/index.ts';
/**
 * A cover fetched through the API only once it scrolls into view.
 *
 * Source covers are read through the server and the book source behind it, one
 * request each, so a list of fifty results must not ask for fifty images at once.
 * Bytes and object URL lifetimes use the same account-scoped cache as book covers.
 */
import { type JSX, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useRuntime } from '../app/providers/runtime-context.tsx';
import { useCover } from './use-cover.ts';

export function LazyCover({
  url,
  title,
  className,
}: {
  url: string | null;
  title: string;
  className?: string;
}): JSX.Element {
  const { api } = useRuntime();
  const client = useQueryClient();
  const { t } = useI18n();
  const frame = useRef<HTMLSpanElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const bytes = url ? client.getQueryData(['book-cover', api.baseUrl, api.currentSession()?.user.id, url]) : null;
  const cached = bytes instanceof Uint8Array && bytes.byteLength > 0;
  // Track whether each URL was already warm when first seen, supporting dynamic url swaps without skipping async fades.
  const seenUrl = useRef<string | null | undefined>(undefined);
  const instantRef = useRef(false);
  if (seenUrl.current !== url) {
    seenUrl.current = url;
    instantRef.current = cached;
  }
  const [visible, setVisible] = useState(false);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const src = useCover(api, url, visible || cached);
  const instant = Boolean(url && instantRef.current);
  const failed = Boolean(src && failedSrc === src);
  const ready = !failed && (instant || (Boolean(src) && loadedSrc === src));

  useEffect(() => {
    const img = imgRef.current;
    if (src && !failed && img?.complete && img.naturalWidth > 0) setLoadedSrc(src);
  }, [src, failed]);

  useEffect(() => {
    const node = frame.current;
    if (!node || visible || !url || cached) return;
    if (typeof IntersectionObserver === 'undefined') {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisible(true);
      },
      { rootMargin: '200px' },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [visible, url, cached]);

  return (
    <span
      ref={frame}
      className={className ? `lazy-cover ${className}` : 'lazy-cover'}
      style={instant && !failed ? undefined : { position: 'relative' }}
      aria-hidden="true"
    >
      {!ready && (
        <span className="lazy-cover-placeholder">{title.trim().slice(0, 1) || t('reader.cover.placeholder')}</span>
      )}
      {src && !failed && (
        <img
          ref={imgRef}
          src={src}
          alt=""
          decoding="async"
          onLoad={() => setLoadedSrc(src)}
          onError={() => setFailedSrc(src)}
          style={
            instant
              ? undefined
              : {
                  position: 'absolute',
                  inset: 0,
                  opacity: ready ? 1 : 0,
                  transition: 'opacity var(--motion-duration) var(--motion-ease)',
                }
          }
        />
      )}
    </span>
  );
}

import { formatApiError, useI18n } from '../../../shared/i18n/index.ts';
import { Button } from '../../../ui/toolkit.tsx';
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { ReaderScreen } from '../../../ui/reader-screen.tsx';
import type { Book } from '../../../api/types.ts';
import { PublicationCache, publicationScope } from '../../../store/publications.ts';
import { resolveReaderBook } from '../resolve-book.ts';

export function ReaderPage() {
  const runtime = useRuntime();
  const { t } = useI18n();
  const navigate = useNavigate();
  const { bookId = '' } = useParams();
  const location = useLocation();
  // A deep link or a cold PWA start has no entry to go back to: 返回 goes to the shelf instead of leaving the app.
  const firstEntry = (window.history.state?.idx ?? (location.key === 'default' ? 0 : 1)) === 0;
  const back = useRef<() => void>(() => undefined);
  back.current = () => {
    if (firstEntry) navigate('/shelf', { replace: true });
    else navigate(-1);
  };
  // 读书笔记 opens a book at one note: the place rides in the navigation state, read once.
  const openAt = useRef(typeof location.state?.openAt === 'string' ? (location.state.openAt as string) : '');
  const host = useRef<HTMLDivElement>(null);
  const [book, setBook] = useState<Book | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    setBook(null);
    setError(null);
    const cache = new PublicationCache(
      runtime.platform.kv,
      runtime.platform.blobs,
      publicationScope(runtime.api.baseUrl || window.location.origin, runtime.api.currentSession()?.user.id ?? ''),
    );
    void resolveReaderBook(runtime.api, runtime.offline, decodeURIComponent(bookId), cache)
      .then((result) => {
        if (live) setBook(result);
      })
      .catch((reason) => {
        if (live) setError(reason);
      });
    return () => {
      live = false;
    };
  }, [runtime, bookId]);
  useEffect(() => {
    if (!host.current || !book) return;
    const screen = new ReaderScreen({
      api: runtime.api,
      offline: runtime.offline,
      sync: runtime.sync,
      downloads: runtime.downloads,
      platform: runtime.platform,
      themeScope: runtime.mediaApi.preferenceScope(),
      settings: runtime.settings.current,
      ...(runtime.pageHost ? { pageHost: runtime.pageHost } : {}),
      ...(runtime.speechBridge ? { speechBridge: runtime.speechBridge } : {}),
      onBack: () => back.current(),
      onSettingsChange: (patch) => {
        void runtime.updateSettings(patch);
      },
      onSignedOut: () => {
        void runtime.api.signOut();
      },
    });
    host.current.replaceChildren(screen.element);
    // Register the reader's own persistence hook. Calling runtime.flush() here
    // would recurse through runtime.registerReader while the app is flushing.
    const unregister = runtime.registerReader(book, () => screen.flushProgress());
    void screen.open(book, openAt.current);
    // Only the first open goes there; a re-mount (settings, account) restores the saved position.
    openAt.current = '';
    return () => {
      unregister();
      const saved = screen.flushProgress();
      screen.dispose();
      host.current?.replaceChildren();
      // Leaving the reader is when 首页's 继续阅读 and the shelf's 最近阅读 are looked at
      // next. Push the position now rather than after the sync debounce, then re-read
      // both instead of showing the cached answer for up to a minute (#663).
      void saved
        .catch(() => undefined)
        .then(() => runtime.offline.flush())
        .then(() => runtime.sync.flush())
        .catch(() => undefined)
        .finally(() => {
          void runtime.queryClient.invalidateQueries({ queryKey: ['home'] });
          void runtime.queryClient.invalidateQueries({ queryKey: ['shelf'] });
        });
    };
  }, [runtime, book, navigate]);
  if (error)
    return (
      <div className="page-state" role="alert">
        <h2>{t('reader.open.failed')}</h2>
        <p>{error instanceof Error ? formatApiError(error) : t('reader.open.requestFailed')}</p>
        <Button onClick={() => back.current()}>{t('common.action.back')}</Button>
      </div>
    );
  if (!book)
    return (
      <div className="page-state" role="status">
        <div className="spinner" aria-hidden="true" />
        <p>{t('reader.open.opening')}</p>
      </div>
    );
  return <div ref={host} className="reader-route-host" />;
}

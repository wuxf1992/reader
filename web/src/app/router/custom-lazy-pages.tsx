import { lazy, Suspense, type ComponentType } from 'react';
import { FloatingNotice } from '../../ui/floating-notice.tsx';
import { useI18n } from '../../shared/i18n/index.ts';

function deferred<K extends string>(load: () => Promise<Record<K, ComponentType>>, name: K) {
  return lazy(() => load().then((module) => ({ default: module[name] })));
}

function LoadingPage() {
  const { t } = useI18n();
  return <FloatingNotice message={t('common.state.loadingPage')} busy />;
}

function screen(Page: ComponentType) {
  return (
    <Suspense fallback={<LoadingPage />}>
      <Page />
    </Suspense>
  );
}

const Tv = deferred(() => import('../../features/tv/pages/TvPage.tsx'), 'TvPage');
export function TvPage() {
  return screen(Tv);
}

const Catalog = deferred(() => import('../../features/media/pages/MediaCatalogPage.tsx'), 'MediaCatalogPage');
export function MediaCatalogPage() {
  return screen(Catalog);
}

const Search = deferred(() => import('../../features/media/pages/MediaSearchPage.tsx'), 'MediaSearchPage');
export function MediaSearchPage() {
  return screen(Search);
}

const Favorites = deferred(() => import('../../features/media/pages/MediaFavoritesPage.tsx'), 'MediaFavoritesPage');
export function MediaFavoritesPage() {
  return screen(Favorites);
}

const History = deferred(() => import('../../features/media/pages/MediaHistoryPage.tsx'), 'MediaHistoryPage');
export function MediaHistoryPage() {
  return screen(History);
}

const Queue = deferred(() => import('../../features/media/pages/MediaQueuePage.tsx'), 'MediaQueuePage');
export function MediaQueuePage() {
  return screen(Queue);
}

const Mine = deferred(() => import('../../features/account/pages/MinePage.tsx'), 'MinePage');
export function MinePage() {
  return screen(Mine);
}

const Settings = deferred(() => import('../../features/account/pages/SettingsPage.tsx'), 'SettingsPage');
export function SettingsPage() {
  return screen(Settings);
}

const LegacySettings = deferred(
  () => import('../../features/account/pages/SettingsPage.tsx'),
  'LegacySettingsRedirect',
);
export function LegacySettingsRedirect() {
  return screen(LegacySettings);
}

const Account = deferred(() => import('../../features/account/pages/AccountPages.tsx'), 'AccountPage');
export function AccountPage() {
  return screen(Account);
}

const Opds = deferred(() => import('../../features/account/pages/AccountPages.tsx'), 'OpdsPage');
export function OpdsPage() {
  return screen(Opds);
}

const Mcp = deferred(() => import('../../features/account/pages/AccountPages.tsx'), 'McpPage');
export function McpPage() {
  return screen(Mcp);
}

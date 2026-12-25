import { t, useI18n } from '../../../shared/i18n/index.ts';
import type { ReactNode } from 'react';
import { PageBackLink, usePageBack } from '../../../shared/ui/custom-page-back.tsx';
import { useLocation } from 'react-router-dom';
import { Icon } from '../../../ui/toolkit.tsx';

export function safeReturnPath(state: unknown): string | undefined {
  const value = (state as { returnTo?: unknown } | null)?.returnTo;
  return typeof value === 'string' && value.startsWith('/') && !value.startsWith('//') ? value : undefined;
}

export function useSourceBack(fallback = '/sources') {
  const target = safeReturnPath(useLocation().state) ?? fallback;
  return { goBack: usePageBack(target) };
}

/** The heading every 书源 page uses: back (honouring in-app history or returnTo), title, an optional subtitle and actions. */
export function SourcesHeader({
  title,
  subtitle,
  backTo = '/sources',
  actions,
}: {
  title: string;
  subtitle?: string;
  backTo?: string;
  actions?: ReactNode;
}) {
  useI18n();
  const target = safeReturnPath(useLocation().state) ?? backTo;

  return (
    <header className="sources-header">
      <PageBackLink
        className="icon-button"
        to={target}
        aria-label={t('common.action.back')}
        title={t('common.action.back')}
      >
        <Icon name="chevron-left" />
      </PageBackLink>
      <div className="sources-header-text">
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions ?? <span aria-hidden="true" />}
    </header>
  );
}

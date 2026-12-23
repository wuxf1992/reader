import { SourceBookDetails } from './SourceBookDetails.tsx';
import type { SourceEntry } from '../../../api/sources.ts';
import { useI18n } from '../../../shared/i18n/index.ts';
import { Sheet } from '../../../ui/sheet.tsx';
import { SHELF_ACTION_LABELS } from '../../../ui/shelf-membership.ts';
import { Button, Callout } from '../../../ui/toolkit.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';

/**
 * A source result's detail, shared by the source hub and a single source's catalog:
 * they show the same entry and offer the same 加入书架 / 阅读 / 从书架拿掉 choices.
 */
export function SourceBookDetailSheet({
  detail,
  sourceId,
  sourceName,
  canPreview,
  onChapterCount,
  pending,
  error,
  acquiring,
  publicationId,
  removing = false,
  onAcquire,
  onRead,
  onRemoveFromShelf,
  onGoToShelf,
  onClose,
  onEdit,
  onChangeCover,
}: {
  detail: SourceEntry;
  sourceId: string;
  sourceName: string | undefined;
  canPreview: boolean;
  onChapterCount: (ref: string, count: number) => void;
  pending: boolean;
  error: Error | null;
  acquiring: boolean;
  /** When set, this entry is already on the caller's shelf under this book id. */
  publicationId?: string | undefined;
  removing?: boolean;
  onAcquire(entry: SourceEntry, option?: string): void;
  onRead?(bookId: string): void;
  onRemoveFromShelf?(entry: SourceEntry, bookId: string): void;
  onGoToShelf?(): void;
  onClose(): void;
  /** 书库's own books only: their metadata and cover are the server's to change. */
  onEdit?(): void;
  onChangeCover?(): void;
}) {
  const { t } = useI18n();
  const options = detail.options ?? [];
  const shelfBookId = publicationId;
  return (
    <Sheet
      title={detail.title || t('sources.detail.title')}
      onClose={onClose}
      footer={
        shelfBookId ? (
          <>
            {onRemoveFromShelf && (
              <Button
                className="danger"
                disabled={removing || acquiring}
                onClick={() => onRemoveFromShelf(detail, shelfBookId)}
              >
                {removing ? t('sources.detail.processing') : SHELF_ACTION_LABELS.remove}
              </Button>
            )}
            {onGoToShelf && (
              <Button disabled={removing} onClick={onGoToShelf}>
                {t('sources.action.goToShelf')}
              </Button>
            )}
            {onRead && (
              <Button className="primary" disabled={removing} onClick={() => onRead(shelfBookId)}>
                {t('sources.action.read')}
              </Button>
            )}
          </>
        ) : options.length ? (
          options.map((option) => (
            <Button
              key={option.id}
              className="primary"
              disabled={option.available === false || acquiring}
              onClick={() => onAcquire(detail, option.id)}
            >
              {option.label}
            </Button>
          ))
        ) : (
          <Button className="primary" disabled={acquiring} onClick={() => onAcquire(detail)}>
            {t('sources.action.addToShelf')}
          </Button>
        )
      }
    >
      {pending && <FloatingNotice message={t('sources.detail.loading')} busy />}
      {error && <Callout tone="error">{error.message}</Callout>}
      <div className="sheet-form">
        <SourceBookDetails
          key={sourceId + ':' + detail.ref}
          entry={detail}
          sourceId={sourceId}
          sourceName={sourceName}
          inShelf={
            shelfBookId ? true : detail.shelfBookId !== undefined || detail.metadata?.shelfState ? false : undefined
          }
          canPreview={canPreview}
          onChapterCount={onChapterCount}
        />
        {(onEdit || onChangeCover) && (
          <div className="book-detail-manage">
            {onEdit && <Button onClick={onEdit}>{t('sources.detail.edit')}</Button>}
            {onChangeCover && <Button onClick={onChangeCover}>{t('sources.detail.changeCover')}</Button>}
          </div>
        )}
      </div>
    </Sheet>
  );
}

import type { SourceEntry } from '../../../api/sources.ts';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { Sheet } from '../../../ui/sheet.tsx';
import { Button, Callout } from '../../../ui/toolkit.tsx';
import { SourceBookDetails } from './SourceBookDetails.tsx';

/**
 * A source result's detail, shared by the source hub, explore view, and a single source's catalog:
 * they show the same entry and offer the same 加入书架 choices.
 */
export function SourceBookDetailSheet({
  detail,
  sourceId,
  sourceName,
  inShelf,
  canPreview,
  onChapterCount,
  pending,
  error,
  acquiring,
  onAcquire,
  onClose,
  onEdit,
  onChangeCover,
}: {
  detail: SourceEntry;
  sourceId: string;
  sourceName: string | undefined;
  inShelf: boolean | undefined;
  canPreview: boolean;
  onChapterCount: (ref: string, count: number) => void;
  pending: boolean;
  error: Error | null;
  acquiring: boolean;
  onAcquire(entry: SourceEntry, option?: string): void;
  onClose(): void;
  /** 书库's own books only: their metadata and cover are the server's to change. */
  onEdit?(): void;
  onChangeCover?(): void;
}) {
  const options = detail.options ?? [];
  const added = Boolean(inShelf);
  return (
    <Sheet onClose={onClose} title={detail.title || '书籍详情'}>
      <div className="sheet-form">
        {pending && <FloatingNotice message="正在读取书籍详情…" busy />}
        {error && <Callout tone="error">{error.message}</Callout>}
        <SourceBookDetails
          key={sourceId + ':' + detail.ref}
          entry={detail}
          sourceId={sourceId}
          sourceName={sourceName}
          inShelf={inShelf}
          canPreview={canPreview}
          onChapterCount={onChapterCount}
        />
        {options.length ? (
          options.map((option) => (
            <Button
              key={option.id}
              disabled={added || option.available === false}
              busy={acquiring}
              onClick={() => onAcquire(detail, option.id)}
            >
              {added ? '已加入书架' : option.label}
            </Button>
          ))
        ) : (
          <Button disabled={added} busy={acquiring} onClick={() => onAcquire(detail)}>
            {added ? '已加入书架' : '加入书架'}
          </Button>
        )}
        {(onEdit || onChangeCover) && (
          <div className="book-detail-manage">
            {onEdit && <Button onClick={onEdit}>编辑信息</Button>}
            {onChangeCover && <Button onClick={onChangeCover}>更换封面</Button>}
          </div>
        )}
      </div>
    </Sheet>
  );
}

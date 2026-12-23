import { t, formatApiError, useI18n } from '../../../shared/i18n/index.ts';
import { useMutation, useMutationState, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import type { SourceEntry } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { notify } from '../../../ui/notifications.ts';
import { describeShelfAction } from '../../../ui/shelf-membership.ts';

export function invalidateSourceShelf(client: QueryClient) {
  void client.invalidateQueries({ queryKey: ['home', 'reading'] });
  for (const key of ['shelf', 'source-acquired', 'source-detail', 'subscriptions', 'search', 'library-files'])
    void client.invalidateQueries({ queryKey: [key] });
}

function sourceBookId(entry: SourceEntry) {
  if (entry.metadata?.shelfState === 'off') return undefined;
  return entry.metadata?.publicationId ?? entry.shelfBookId ?? undefined;
}

// Keep only successful changes made since the displayed catalog was loaded.
// Provider references are opaque (even "__proto__" is a valid key) and scoped to one source.
export function useSourceShelf(sourceId: string, onAdded?: (entry: SourceEntry, id: string) => void) {
  useI18n();
  const { api, offline } = useRuntime();
  const client = useQueryClient();
  const account = () => JSON.stringify([api.baseUrl, api.currentSession()?.user.id]);
  const owner = account();
  const [changes, setChanges] = useState(new Map<string, string | null>());
  const [busyId, setBusyId] = useState<string | null>(null);
  const active = useRef(0);
  useEffect(() => {
    setChanges(new Map());
    setBusyId(null);
    return () => {
      active.current++;
    };
  }, [sourceId, owner]);

  const bookIdFor = (entry: SourceEntry) =>
    changes.has(entry.ref) ? (changes.get(entry.ref) ?? undefined) : sourceBookId(entry);
  const remember = (ref: string, id: string | null) => setChanges((old) => new Map(old).set(ref, id));

  const mutationKey = ['source-acquire', owner, sourceId];
  const acquiringRefs = useMutationState({
    filters: { mutationKey, exact: true, status: 'pending' },
    select: (mutation) => (mutation.state.variables as { entry: SourceEntry }).entry.ref,
  });
  const acquire = useMutation({
    mutationKey,
    mutationFn: ({ entry, option }: { entry: SourceEntry; option?: string; run: number }) =>
      api.acquireSource(sourceId, entry.ref, option),
    onSuccess(result, { entry, run }) {
      if (result.kind === 'action-required') {
        notify(result.action?.label ?? t('sources.acquire.authorize'), { kind: 'error' });
      } else if (result.publicationId) {
        invalidateSourceShelf(client);
        if (run !== active.current || account() !== owner) return;
        remember(entry.ref, result.publicationId);
        if (onAdded) onAdded(entry, result.publicationId);
        else notify(t('customSources.shelf.added', { title: entry.title }), { kind: 'success' });
      }
    },
    onError: (reason) =>
      notify(reason instanceof Error ? formatApiError(reason) : t('sources.acquire.failed'), { kind: 'error' }),
  });
  const acquireEntry = (entry: SourceEntry, option?: string) =>
    acquire.mutate({ entry, run: active.current, ...(option !== undefined ? { option } : {}) });

  // A late response must never evict the new account's offline books.
  async function changeShelf(id: string, action: 'add' | 'remove' | 'delete', entry?: SourceEntry) {
    const run = active.current;
    if (action === 'delete') {
      const pending = offline.outbox();
      if (pending.progress.some((item) => item.bookId === id) || pending.notes.some((item) => item.bookId === id)) {
        notify(t('customSources.shelf.syncBeforeDeleting'), { kind: 'error' });
        return false;
      }
    }
    setBusyId(id);
    try {
      const result =
        action === 'delete'
          ? await api.deleteSourceAcquired(sourceId, id)
          : await api.browseBatchShelf({ bookIds: [id] }, action);
      if ('applied' in result && action !== 'delete') {
        notify(describeShelfAction(action, result), { kind: result.applied ? 'success' : 'error' });
        if (!result.applied) return false;
      }
      invalidateSourceShelf(client);
      if (account() !== owner) return false;
      if (action === 'remove' || ('deletedFile' in result && !result.retainedOnShelf)) {
        await offline
          .removeBooks([id])
          .catch(() => notify(t('customSources.shelf.offlineSaveFailed'), { kind: 'error' }));
      }
      if (run !== active.current || account() !== owner) return false;
      if (entry) remember(entry.ref, null);
      else setChanges(new Map());
      if ('deletedFile' in result)
        notify(
          result.deletedFile ? t('customSources.shelf.sourceCopyDeleted') : t('customSources.shelf.sharedFileRetained'),
          { kind: 'success' },
        );
      return true;
    } catch (reason) {
      notify(reason instanceof Error ? formatApiError(reason) : t('sources.explore.actionFailed'), { kind: 'error' });
      return false;
    } finally {
      if (run === active.current) setBusyId(null);
    }
  }
  return { acquiringRefs, acquiring: acquiringRefs.length > 0, acquireEntry, bookIdFor, busyId, changeShelf };
}

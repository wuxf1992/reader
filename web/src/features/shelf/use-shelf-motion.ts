import { useEffect, useLayoutEffect, useRef } from 'react';
import type { ReadingState } from '../../api/types.ts';
import type { AppRuntime } from '../../app/runtime.ts';
import type { useShelf } from './queries/shelf.queries.ts';
import { animateShelfPositions, captureShelfPositions, resetShelfMotion, type ShelfSnapshot } from './shelf-motion.ts';

interface ShelfView {
  page: number;
  sort: string;
  search: string;
  status?: ReadingState | undefined;
  series?: string | undefined;
  tag?: string | undefined;
}

export function useShelfMotion(runtime: AppRuntime, view: ShelfView, query: ReturnType<typeof useShelf>) {
  const gridRef = useRef<HTMLDivElement>(null);
  const motionAnimations = useRef(new Map<string, Animation>());
  const pendingMotion = useRef<{ key: string; before: ShelfSnapshot } | null>(null);
  const identity = (view: ShelfView) =>
    JSON.stringify([
      runtime.api.baseUrl,
      runtime.api.currentSession()?.user.id,
      view.page,
      view.sort,
      view.search.trim(),
      view.status ?? '',
      view.series ?? '',
      view.tag ?? '',
    ]);
  const currentIdentity = identity(view);
  useLayoutEffect(() => {
    const grid = gridRef.current;
    const pending = pendingMotion.current;
    if (!grid) {
      if (
        pending &&
        (pending.key !== currentIdentity ||
          (query.error && !query.isFetching) ||
          (query.data && !query.isPlaceholderData))
      )
        pendingMotion.current = null;
      return;
    }
    if (pending && (pending.key !== currentIdentity || (query.error && !query.isFetching))) {
      pendingMotion.current = null;
      resetShelfMotion(grid, motionAnimations.current);
    } else if (pending && pending.key === currentIdentity && query.data && !query.isPlaceholderData) {
      pendingMotion.current = null;
      animateShelfPositions(
        grid,
        pending.before,
        motionAnimations.current,
        matchMedia('(prefers-reduced-motion: reduce)').matches,
      );
    }
  }, [currentIdentity, query.data, query.error, query.isFetching, query.isPlaceholderData]);
  useEffect(
    () => () => {
      for (const animation of motionAnimations.current.values()) animation.cancel();
      motionAnimations.current.clear();
    },
    [],
  );

  function prepareMotion(next: ShelfView, animate: boolean) {
    const targetIdentity = identity(next);
    const changed = targetIdentity !== currentIdentity;
    if (changed) {
      const grid = gridRef.current;
      if (animate) {
        const scroller = grid?.closest<HTMLElement>('.shelf') ?? document.querySelector<HTMLElement>('.shelf-screen');
        const before = grid
          ? captureShelfPositions(grid, motionAnimations.current)
          : {
              positions: new Map<string, { left: number; top: number; opacity: number }>(),
              scrollLeft: scroller?.scrollLeft ?? 0,
              scrollTop: scroller?.scrollTop ?? 0,
            };
        pendingMotion.current = { key: targetIdentity, before };
      } else {
        pendingMotion.current = null;
        if (grid) {
          resetShelfMotion(grid, motionAnimations.current);
        }
      }
    }
    return changed;
  }
  return { gridRef, prepareMotion };
}

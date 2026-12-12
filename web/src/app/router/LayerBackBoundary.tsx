import { useEffect, useRef } from 'react';
import { useBlocker } from 'react-router-dom';
import { topBackLayer } from '../../ui/back-layers.ts';

/** A same-app history traversal dismisses one overlay before leaving its page. */
export function LayerBackBoundary() {
  const pending = useRef<ReturnType<typeof topBackLayer>>(undefined);
  const blocker = useBlocker(({ historyAction }) => {
    if (historyAction !== 'POP') return false;
    pending.current = topBackLayer();
    return !!pending.current;
  });
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const layer = pending.current;
    pending.current = undefined;
    blocker.reset();
    // A close can render the reader synchronously. Never pass a delayed back
    // to the next sheet if the original one already finished closing.
    queueMicrotask(() => {
      if (layer && topBackLayer() === layer) layer.back();
    });
  }, [blocker]);
  return null;
}

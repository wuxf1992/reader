/**
 * ReaderScreen mounts a separate React root. Track open UI by actual element,
 * including menus rendered inside dialogs, without adding browser history entries.
 */
interface Layer {
  element: HTMLElement;
  back: () => void;
}

const layers: Layer[] = [];

export function registerBackLayer(element: HTMLElement, back: () => void): () => void {
  const layer = { element, back };
  // React mounts child layout effects first when both are opened together.
  const child = layers.findIndex((other) => element.contains(other.element));
  layers.splice(child < 0 ? layers.length : child, 0, layer);
  return () => {
    const index = layers.indexOf(layer);
    if (index >= 0) layers.splice(index, 1);
  };
}

export function topBackLayer(): Layer | undefined {
  for (let i = layers.length - 1; i >= 0; i--) {
    if (layers[i].element.isConnected) return layers[i];
  }
  return undefined;
}

export function restoreOpener(previous: HTMLElement | null): void {
  queueMicrotask(() => {
    const top = topBackLayer();
    if (previous?.isConnected && (!top || top.element.contains(previous))) previous.focus({ preventScroll: true });
  });
}

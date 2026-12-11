// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReaderApi } from '../src/api/client.ts';
import type { AppRuntime } from '../src/app/runtime.ts';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { render } from '../src/shared/ui/render-root.ts';
import { LazyCover } from '../src/ui/lazy-cover.tsx';

const root = document.createElement('div');
document.body.append(root);
let client: QueryClient;
const create = vi.fn(() => 'blob:lazy-' + create.mock.calls.length);
const revoke = vi.fn();
const cover = '/api/v1/sources/s1/cover?url=a';

function setup(load: (...args: unknown[]) => Promise<Uint8Array>) {
  create.mockClear();
  revoke.mockClear();
  vi.stubGlobal(
    'URL',
    class extends URL {
      static override createObjectURL = create;
      static override revokeObjectURL = revoke;
    },
  );
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  const api = {
    baseUrl: 'https://reader.test',
    currentSession: () => ({ user: { id: 'u1' } }),
    coverBytes: vi.fn(load),
  } as unknown as ReaderApi;
  const runtime = { api } as AppRuntime;
  const mount = (node: React.ReactNode) =>
    act(() =>
      render(
        <QueryClientProvider client={client}>
          <RuntimeContext.Provider value={runtime}>{node}</RuntimeContext.Provider>
        </QueryClientProvider>,
        root,
      ),
    );
  return { api, mount };
}

afterEach(() => {
  act(() => render(null, root));
  client?.clear();
  vi.unstubAllGlobals();
});

it('renders warm-cached covers immediately without placeholder flash or fade', () => {
  const observe = vi.fn();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe = observe;
      disconnect = vi.fn();
    },
  );
  const { api, mount } = setup(async () => new Uint8Array([1]));
  client.setQueryData(['book-cover', api.baseUrl, 'u1', cover], new Uint8Array([1]));

  mount(<LazyCover url={cover} title="三体" />);

  const img = root.querySelector('img');
  expect(img).not.toBeNull();
  expect(img?.getAttribute('decoding')).toBe('async');
  expect(img?.style.opacity).toBe('');
  expect(root.querySelector('.lazy-cover-placeholder')).toBeNull();
  expect(observe).not.toHaveBeenCalled();
});

it('keeps placeholder until decoded then fades in async covers smoothly', async () => {
  let onIntersect!: (entries: Partial<IntersectionObserverEntry>[]) => void;
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: (entries: Partial<IntersectionObserverEntry>[]) => void) {
        onIntersect = cb;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const { mount } = setup(async () => new Uint8Array([2]));

  mount(<LazyCover url={cover} title="三体" />);
  expect(root.querySelector('img')).toBeNull();
  expect(root.querySelector('.lazy-cover-placeholder')?.textContent).toBe('三');

  await act(async () => {
    onIntersect([{ isIntersecting: true }]);
  });
  await vi.waitFor(() => expect(root.querySelector('img')).not.toBeNull());

  const img = root.querySelector('img')!;
  expect(img.style.opacity).toBe('0');
  expect(img.style.transition).toContain('var(--motion-duration)');
  expect(root.querySelector('.lazy-cover-placeholder')).not.toBeNull();

  act(() => {
    img.dispatchEvent(new Event('load'));
  });
  expect(img.style.opacity).toBe('1');
  expect(root.querySelector('.lazy-cover-placeholder')).toBeNull();
});

it('ignores empty cached bytes, supports dynamic url swaps, handles complete images, and falls back on error', async () => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe = vi.fn();
      disconnect = vi.fn();
    },
  );
  const coverB = '/api/v1/sources/s1/cover?url=b';
  const { api, mount } = setup(async () => new Uint8Array([3]));
  // Empty Uint8Array must not count as warm-cached.
  client.setQueryData(['book-cover', api.baseUrl, 'u1', cover], new Uint8Array(0));
  client.setQueryData(['book-cover', api.baseUrl, 'u1', coverB], new Uint8Array([9]));

  mount(<LazyCover url={cover} title="三体" />);
  expect(root.querySelector('img')).toBeNull();
  expect(root.querySelector('.lazy-cover-placeholder')?.textContent).toBe('三');

  // Dynamic swap to a warm-cached url paints immediately without fade.
  mount(<LazyCover url={coverB} title="球状闪电" />);
  const warmImg = root.querySelector('img')!;
  expect(warmImg).not.toBeNull();
  expect(warmImg.style.opacity).toBe('');
  expect(root.querySelector('.lazy-cover-placeholder')).toBeNull();

  // Error hides broken image and restores placeholder instead of sticking invisible.
  act(() => {
    warmImg.dispatchEvent(new Event('error'));
  });
  expect(root.querySelector('img')).toBeNull();
  expect(root.querySelector('.lazy-cover-placeholder')?.textContent).toBe('球');

  // Already-complete async image flips ready in useEffect without waiting for onLoad.
  const coverC = '/api/v1/sources/s1/cover?url=c';
  const protoComplete = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'complete');
  const protoWidth = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'naturalWidth');
  Object.defineProperty(HTMLImageElement.prototype, 'complete', { configurable: true, get: () => true });
  Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', { configurable: true, get: () => 120 });
  try {
    let onIntersect!: (entries: Partial<IntersectionObserverEntry>[]) => void;
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: (entries: Partial<IntersectionObserverEntry>[]) => void) {
          onIntersect = cb;
        }
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
    mount(<LazyCover url={coverC} title="黑暗森林" />);
    await act(async () => {
      onIntersect([{ isIntersecting: true }]);
    });
    await vi.waitFor(() => expect(root.querySelector('img')?.style.opacity).toBe('1'));
    expect(root.querySelector('.lazy-cover-placeholder')).toBeNull();
  } finally {
    if (protoComplete) Object.defineProperty(HTMLImageElement.prototype, 'complete', protoComplete);
    if (protoWidth) Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', protoWidth);
  }
});

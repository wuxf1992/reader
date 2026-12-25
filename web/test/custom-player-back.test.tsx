// @vitest-environment jsdom
import { act } from 'react';
import { createMemoryRouter, RouterProvider, Outlet } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { LayerBackBoundary } from '../src/app/router/LayerBackBoundary.tsx';
import { RuntimeContext } from '../src/app/providers/runtime-context.tsx';
import { render } from '../src/shared/ui/render-root.ts';
import { MediaPlayerPage } from '../src/features/media/pages/MediaPlayerPage.tsx';
import { usePlaybackStore } from '../src/features/media/stores/playback.store.ts';

vi.mock('../src/features/media/components/playback-controls.tsx', () => ({ PlaybackControls: () => null }));

it.each(['queue', 'lyrics', 'chapters'])(
  'Back closes %s without leaving playback or changing the part',
  async (panel) => {
    const channel = panel === 'chapters' ? 'audiobook' : 'music';
    const player = {
      currentItemId: 'a',
      currentPartId: 'b',
      element: document.createElement('div'),
      setControlsExpanded: vi.fn(),
    };
    const runtime = { player, mediaApi: { preferenceScope: () => 'test' } } as never;
    const main = '/media/' + channel + '/player';
    const root = document.body.appendChild(document.createElement('div'));
    const router = createMemoryRouter(
      [
        {
          element: (
            <>
              <LayerBackBoundary />
              <Outlet />
            </>
          ),
          children: [
            { path: '/me', element: null },
            { path: '/media/:channel/player/:panel?', element: <MediaPlayerPage /> },
          ],
        },
      ],
      { initialEntries: ['/me', main + '/' + panel + '?item=a&part=b'] },
    );
    usePlaybackStore.setState({ active: true, itemId: 'a', partId: 'b', channel });
    try {
      await act(async () =>
        render(
          <RuntimeContext.Provider value={runtime}>
            <RouterProvider router={router} />
          </RuntimeContext.Provider>,
          root,
        ),
      );
      await act(async () => {
        await router.navigate(-1);
      });
      expect(router.state.location.pathname).toBe(main);
      expect(router.state.location.search).toBe('?item=a&part=b');
      await act(async () => {
        await router.navigate(-1);
      });
      expect(router.state.location.pathname).toBe('/me');
    } finally {
      act(() => render(null, root));
      root.remove();
      router.dispose();
      usePlaybackStore.setState(usePlaybackStore.getInitialState());
    }
  },
);

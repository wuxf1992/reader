// @vitest-environment jsdom
import { act } from 'react';
import { createHashRouter, RouterProvider, useLocation } from 'react-router-dom';
import { expect, it, vi } from 'vitest';
import { PageBackLink, PageBackScope, usePageBack } from '../src/shared/ui/custom-page-back.tsx';
import { MediaPageFrame } from '../src/features/media/components/MediaPageFrame.tsx';
import { render } from '../src/shared/ui/render-root.ts';

let finishSave: () => void;
function Editor() {
  finishSave = usePageBack('/sources');
  return null;
}

function Page() {
  const { pathname } = useLocation();
  return (
    <PageBackScope>
      <MediaPageFrame
        title="test"
        {...(pathname === '/search' ? { fallback: '/' } : pathname === '/me/settings' ? { backTo: '/me' } : {})}
      >
        {pathname === '/sources/manage/new' ? <Editor /> : pathname}
      </MediaPageFrame>
    </PageBackScope>
  );
}

it('returns through search results and skips filter entries without duplicating the parent', async () => {
  history.replaceState(null, '', '#/shelf');
  const router = createHashRouter([{ path: '*', element: <Page /> }]);
  const root = document.createElement('div');
  document.body.append(root);
  const clickBack = async (url: string) => {
    await act(async () => {
      root.querySelector<HTMLAnchorElement>('.media-back-button')!.click();
      await vi.waitFor(() => expect(location.hash).toBe('#' + url));
    });
    expect(router.state.location.pathname + router.state.location.search).toBe(url);
  };
  try {
    await act(async () => render(<RouterProvider router={router} />, root));
    for (const url of ['/search', '/search?q=book', '/media/video/items/42']) {
      await act(async () => {
        await router.navigate(url);
      });
    }
    await clickBack('/search?q=book');
    await clickBack('/shelf');
    expect(history.state.idx).toBe(0);
    await act(async () => {
      await router.navigate('/me');
    });
    await act(async () => {
      await router.navigate('/me/settings');
    });
    await clickBack('/me');
    expect(history.state.idx).toBe(1);
    await act(async () => {
      await router.navigate('/search', { replace: true });
    });
    await clickBack('/shelf');
    await act(async () => {
      await router.navigate('/search', { replace: true });
    });
    await clickBack('/');
    expect(history.state.idx).toBe(0);
    await act(async () => {
      await router.navigate('/sources/manage/new');
    });
    await act(async () => {
      await router.navigate('/me');
    });
    await act(async () => {
      finishSave();
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(location.hash).toBe('#/me');
    expect(history.state.idx).toBe(2);
  } finally {
    act(() => render(null, root));
    router.dispose();
    root.remove();
    history.replaceState(null, '', '/');
  }
});

it('forwards caller onClick on PageBackLink and respects preventDefault', async () => {
  history.replaceState(null, '', '#/shelf');
  const clicked = vi.fn((event: React.MouseEvent<HTMLAnchorElement>) => event.preventDefault());
  const router = createHashRouter([
    {
      path: '*',
      element: (
        <PageBackScope>
          <PageBackLink to="/" onClick={clicked}>
            back
          </PageBackLink>
        </PageBackScope>
      ),
    },
  ]);
  const root = document.createElement('div');
  document.body.append(root);
  try {
    await act(async () => render(<RouterProvider router={router} />, root));
    await act(async () => {
      root.querySelector<HTMLAnchorElement>('a')!.click();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(clicked).toHaveBeenCalledOnce();
    expect(router.state.location.pathname).toBe('/shelf');
  } finally {
    act(() => render(null, root));
    router.dispose();
    root.remove();
    history.replaceState(null, '', '/');
  }
});

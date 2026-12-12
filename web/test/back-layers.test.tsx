// @vitest-environment jsdom
import { act, useState } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { expect, it } from 'vitest';
import { LayerBackBoundary } from '../src/app/router/LayerBackBoundary.tsx';
import { render } from '../src/shared/ui/render-root.ts';
import { Sheet } from '../src/ui/sheet.tsx';
import { topBackLayer } from '../src/ui/back-layers.ts';

function Panels() {
  const [open, setOpen] = useState(true);
  const [child, setChild] = useState(false);
  const [busy, setBusy] = useState(true);
  const [section, setSection] = useState(true);
  return open ? (
    <Sheet
      title={section ? '子页' : '设置'}
      onBack={section ? () => setSection(false) : undefined}
      onClose={() => setOpen(false)}
    >
      <input defaultValue="原值" />
      <button id="open" onClick={() => setChild(true)}>
        目录
      </button>
      {child && (
        <Sheet title="目录" busy={busy} onClose={() => setChild(false)}>
          <button id="finish" onClick={() => setBusy(false)}>
            完成
          </button>
        </Sheet>
      )}
    </Sheet>
  ) : null;
}

it('consumes one back per layer across React roots and preserves the underlying form while busy', async () => {
  const app = document.createElement('div');
  const reader = document.createElement('div');
  document.body.append(app, reader);
  const router = createMemoryRouter(
    [
      { path: '/shelf', element: <div /> },
      { path: '/reader', element: <LayerBackBoundary /> },
    ],
    { initialEntries: ['/shelf', '/reader'] },
  );
  const back = async () => {
    await act(async () => {
      await router.navigate(-1);
    });
    return topBackLayer()?.element.getAttribute('aria-label');
  };
  try {
    await act(async () => {
      render(<RouterProvider router={router} />, app);
      render(<Panels />, reader);
    });
    reader.querySelector('input')!.value = '修改';
    act(() => reader.querySelector<HTMLButtonElement>('#open')!.click());
    expect(await back()).toBe('目录');
    act(() => reader.querySelector<HTMLButtonElement>('#finish')!.click());
    expect(await back()).toBe('子页');
    expect(reader.querySelector('input')!.value).toBe('修改');
    expect(await back()).toBe('设置');
    expect(await back()).toBeUndefined();
    expect(router.state.location.pathname).toBe('/reader');
    await back();
    expect(router.state.location.pathname).toBe('/shelf');
  } finally {
    act(() => {
      render(null, reader);
      render(null, app);
    });
    router.dispose();
    reader.remove();
    app.remove();
  }
});

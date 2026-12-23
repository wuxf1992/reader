import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';

const origin = 'https://player.test';
const info = origin + '/api/v1/sources/playback/' + 'a'.repeat(24) + '/' + 'b'.repeat(24) + '/info';
const items = Array.from({ length: 100 }, (_, i) => ({
  title: '测试频道 ' + i,
  forms: [{ id: 'live-play', title: '播放', submit: '线路 1 (HTTPS)', fields: [], values: { channel: String(i) } }],
}));
function workspace(channel) {
  return {
    tv: true,
    values: { source: 'test', group: 'demo', channel },
    page: { title: '测试', sections: [{ title: '频道', items }] },
    playback: { kind: 'file', mode: 'live', title: items[channel].title, url: origin + '/' + channel + '.mp4' },
  };
}
const hash = new URLSearchParams({ ...workspace('65').playback, info });
for (const engine of [webkit, chromium]) {
  const browser = await engine.launch();
  try {
    for (const [width, height] of [
      [1280, 800],
      [768, 1024],
      [844, 390],
      [390, 844],
    ]) {
      const page = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width, height },
        hasTouch: width < 1000,
        isMobile: width < 1000,
      });
      page.setDefaultTimeout(5000);
      const errors = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.route('**/*', async (route) => {
        const req = route.request();
        const path = new URL(req.url()).pathname;
        if (path.endsWith('/workspace'))
          return route.fulfill({ json: workspace(req.postDataJSON()?.values?.channel ?? '65') });
        if (path === '/device-player.html' || path.startsWith('/assets/'))
          return route.fulfill({ path: new URL('../../dist' + path, import.meta.url).pathname });
        return route.abort();
      });
      await page.goto(origin + '/device-player.html#' + hash);
      const stage = page.locator('.live-stage');
      const list = page.locator('.live-drawer-list');
      const current = page.locator('.live-channel-row.is-current');
      await current.waitFor({ state: 'attached' });
      const state = (name) => stage.evaluate((el, key) => el.classList.contains(key), name);
      const dock = height > 540 && width >= 721;
      assert.equal(await state('is-docked'), dock);
      assert.equal(await state('is-drawer'), width !== 390);
      if (width !== 390) {
        await page.waitForFunction(() => document.querySelector('.live-drawer-list').scrollTop > 0);
        await page.waitForTimeout(320);
        const row = await current.boundingBox();
        const box = await list.boundingBox();
        assert(row.y >= box.y && row.y + row.height <= box.y + box.height + 1);
        if (dock) {
          const drawer = await page.locator('.live-drawer').boundingBox();
          const video = await page.locator('.live-video').boundingBox();
          assert(drawer.x + drawer.width <= video.x);
          assert(video.x + video.width <= width + 1);
        }
        const scroll = await list.evaluate((el) => el.scrollTop);
        await page.locator('.live-channel-btn').nth(66).click();
        await page.waitForFunction(
          () => document.querySelector('.live-video').getAttribute('aria-label') === '测试频道 66',
        );
        assert.equal(await state('is-drawer'), dock);
        assert.equal(await list.evaluate((el) => el.scrollTop), scroll);
        if (dock) {
          if (width === 1280 && engine === chromium) {
            await page.evaluate(() => document.activeElement.blur());
            await page.keyboard.press('Space');
            await page.locator('[aria-label="全屏"]').click();
            await page.waitForFunction(() => document.fullscreenElement && !document.querySelector('.is-drawer'));
            await page.evaluate(() => document.exitFullscreen());
            await page.locator('.is-docked').waitFor();
          }
          await page.locator('[aria-label="关闭频道菜单"]').click();
          await page.reload();
          await current.waitFor({ state: 'attached' });
          assert.equal(await state('is-drawer'), false);
        }
      }
      assert.deepEqual(errors, []);
      console.log('PASS', engine.name(), width, height);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

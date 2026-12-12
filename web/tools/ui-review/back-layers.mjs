import assert from 'node:assert/strict';
import { chromium, webkit } from 'playwright';
import { createReviewServer } from './server.mjs';

const server = createReviewServer({ port: 0 });
const origin = await server.listen();
try {
  for (const engine of [webkit, chromium]) {
    const browser = await engine.launch();
    try {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        isMobile: true,
        serviceWorkers: 'block',
      });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.route('https://wuxf.top/**', (route) => route.abort());
      await page.goto(origin + '/#/shelf');
      await page.getByText('更换服务地址', { exact: true }).click();
      await page.locator('input[type=url]').fill(origin);
      await page.locator('input[autocomplete=username]').fill('review');
      await page.locator('input[type=password]').fill('password12');
      await page.locator('button[type=submit]').click();
      await page.locator('.shelf-screen').waitFor();
      await page.getByRole('link', { name: /剑来 第1卷/ }).first().click();
      await page.locator('book-content .book-flow p').first().waitFor();
      const url = page.url();
      const index = await page.evaluate(() => history.state.idx);
      assert(index > 0);
      const back = () => page.evaluate(() => history.back());
      const button = (name) => page.getByRole('button', { name, exact: true }).click();
      const panel = (name) => page.getByRole('dialog', { name, exact: true }).waitFor();
      async function dismiss(parent) {
        await back();
        if (parent) await panel(parent);
        else await page.locator('dialog').waitFor({ state: 'detached' });
        await page.waitForFunction((idx) => history.state?.idx === idx, index);
        assert.equal(page.url(), url);
      }
      async function open(name) {
        if ((await page.locator('.reader-screen').getAttribute('data-chrome')) === 'hidden') {
          const b = await page.locator('book-content').boundingBox();
          await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2);
        }
        await button(name);
      }
      await open('设置');
      await button('字体与间距');
      await panel('字体与间距');
      await page.getByRole('combobox', { name: '字体', exact: true }).click();
      await page.getByRole('listbox').waitFor();
      await back();
      await page.getByRole('listbox').waitFor({ state: 'detached' });
      await panel('字体与间距');
      await page.waitForFunction((idx) => history.state?.idx === idx, index);
      await dismiss('阅读设置');
      await button('字体与间距');
      await panel('字体与间距');
      await page.keyboard.press('Escape');
      await panel('阅读设置');
      await button('阅读工具');
      await panel('阅读工具');
      await dismiss('阅读设置');
      await dismiss();
      await open('目录');
      await panel('目录');
      await dismiss();
      await back();
      await page.locator('.shelf-screen').waitFor();
      assert.deepEqual(errors, []);
      console.log('PASS', engine.name(), 'settings, tools, directory, return to shelf');
    } finally {
      await browser.close();
    }
  }
} finally {
  await server.close();
}

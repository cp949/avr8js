import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const server = await preview({ preview: { host: '127.0.0.1', port: 0 } });
let browser;

try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error));
  page.on('dialog', async (dialog) => {
    errors.push(new Error(dialog.message()));
    await dialog.dismiss();
  });
  await page.route(/^https?:\/\/fonts\.googleapis\.com\//, (route) =>
    route.fulfill({ contentType: 'text/css', body: '' }),
  );
  await page.route(/^https?:\/\/cdnjs\.cloudflare\.com\/.*\/vs\/loader\.js$/, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `
        window.require = (_, load) => load();
        window.require.config = () => {};
        window.monaco = { editor: { create(element, options) {
          element.dataset.ready = 'true';
          return {
            getValue: () => options.value,
            getModel: () => ({ getValue: () => options.value }),
          };
        } } };
      `,
    }),
  );
  let attempts = 0;
  await page.route('https://hexi.wokwi.com/build', (route) => {
    const request = route.request();
    assert.equal(request.method(), 'POST');
    assert.match(request.postDataJSON().sketch, /void setup\(\)/);
    attempts++;
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json:
        attempts === 1
          ? { stderr: 'Compilation failed', stdout: '', hex: '' }
          : { stderr: '', stdout: '', hex: ':02000000FFCF30\n:00000001FF' },
    });
  });

  const address = server.httpServer.address();
  assert(address && typeof address === 'object');
  await page.goto(`http://127.0.0.1:${address.port}`);
  await page.locator('.code-editor[data-ready=true]').waitFor();
  const run = page.getByRole('button', { name: 'Run', exact: true });
  const stop = page.getByRole('button', { name: 'Stop', exact: true });

  await run.click();
  await page.getByText('Compilation failed', { exact: true }).waitFor();
  assert(await run.isEnabled());
  assert(await stop.isDisabled());

  await run.click();
  await page.getByText(/^Simulation time:/).waitFor();
  assert(await run.isDisabled());
  assert(await stop.isEnabled());
  await stop.click();
  assert(await run.isEnabled());
  assert(await stop.isDisabled());
  assert.equal(attempts, 2);
  assert.deepEqual(errors, []);
  console.log('Chromium: 컴파일 실패 후 재실행과 빌드된 AVR8js 실행·중지 확인');
} finally {
  await browser?.close();
  await new Promise((resolve, reject) =>
    server.httpServer.close((error) => (error ? reject(error) : resolve())),
  );
}

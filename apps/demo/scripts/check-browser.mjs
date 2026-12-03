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
  const cancelledCompile = Promise.withResolvers();
  const restartedCompile = Promise.withResolvers();
  const compileResponses = [
    { stderr: 'Compilation failed', stdout: '', hex: '' },
    { stderr: '', stdout: 'Compile diagnostics', hex: ':02000000FFCF31\n:00000001FF' },
    { stderr: '', stdout: '', hex: ':02000000FFCF30\n:00000001FF' },
    cancelledCompile.promise,
    restartedCompile.promise,
  ];
  let attempts = 0;
  const compileUrl = 'https://hexi.wokwi.com/build';
  await page.route(compileUrl, async (route) => {
    const request = route.request();
    assert.equal(request.method(), 'POST');
    assert.match(request.postDataJSON().sketch, /void setup\(\)/);
    const pendingResponse = compileResponses[attempts++];
    assert(pendingResponse);
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: await pendingResponse,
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
  const compilerOutput = page.locator('#compiler-output-text');
  await compilerOutput
    .getByText(/Intel HEX loading failed at line 1: Invalid record checksum/)
    .waitFor();
  assert.match(
    await compilerOutput.textContent(),
    /^Compile diagnostics\nIntel HEX loading failed/,
  );
  assert.equal(await page.getByText('Program running...').count(), 0);
  assert.equal(await page.getByText(/^Simulation time:/).count(), 0);
  assert(await run.isEnabled());
  assert(await stop.isDisabled());

  await run.click();
  await page.getByText(/^Simulation time:/).waitFor();
  assert(await run.isDisabled());
  assert(await stop.isEnabled());
  await stop.click();
  assert(await run.isEnabled());
  assert(await stop.isDisabled());
  assert.equal(attempts, 3);
  console.log('Chromium: 컴파일 실패, HEX 로딩 실패, 정상 재실행·중지 확인');

  await page.evaluate((buildUrl) => {
    const fetch = window.fetch.bind(window);
    const cancelled = { aborted: false, bodyRead: false };
    window.cancelledCompile = cancelled;
    window.fetch = async (url, options) => {
      if (url !== buildUrl) {
        return fetch(url, options);
      }
      window.fetch = fetch;

      // 첫 요청의 취소 신호를 기록하고 늦은 응답을 브라우저에 전달한다.
      options.signal?.addEventListener('abort', () => (cancelled.aborted = true), { once: true });
      const response = await fetch(url, { ...options, signal: undefined });
      const readJson = response.json.bind(response);
      response.json = async () => {
        const body = await readJson();
        // 앱이 응답을 처리한 뒤 다음 태스크에서 검사할 수 있게 한다.
        setTimeout(() => (cancelled.bodyRead = true), 0);
        return body;
      };
      return response;
    };
  }, compileUrl);

  const status = page.locator('#status-label');
  const previousOutput = await compilerOutput.textContent();
  await Promise.all([page.waitForRequest(compileUrl), run.click()]);
  assert(await run.isDisabled());
  assert(await stop.isEnabled());
  assert.equal(await status.textContent(), 'Compiling...');
  await stop.click();
  assert(await run.isEnabled());
  assert(await stop.isDisabled());
  assert.equal(await status.textContent(), '');
  assert(await page.evaluate(() => window.cancelledCompile.aborted));

  await Promise.all([page.waitForRequest(compileUrl), run.click()]);
  cancelledCompile.resolve({
    stderr: '',
    stdout: 'Cancelled compile output',
    hex: ':02000000FFCF30\n:00000001FF',
  });
  await page.waitForFunction(() => window.cancelledCompile.bodyRead);
  assert.equal(await status.textContent(), 'Compiling...');
  assert.equal(await compilerOutput.textContent(), previousOutput);
  assert(await run.isDisabled());
  assert(await stop.isEnabled());

  restartedCompile.resolve({
    stderr: '',
    stdout: 'Restarted compile output',
    hex: ':02000000FFCF30\n:00000001FF',
  });
  await page.getByText(/^Simulation time:/).waitFor();
  assert.equal(await compilerOutput.textContent(), 'Restarted compile output\nProgram running...');
  await stop.click();
  assert(await run.isEnabled());
  assert(await stop.isDisabled());
  assert.equal(await status.textContent(), '');
  assert.equal(attempts, 5);
  assert.deepEqual(errors, []);
  console.log('Chromium: 컴파일 취소, 이전 응답 도착 후 재실행·중지 확인');
} finally {
  await browser?.close();
  await new Promise((resolve, reject) =>
    server.httpServer.close((error) => (error ? reject(error) : resolve())),
  );
}

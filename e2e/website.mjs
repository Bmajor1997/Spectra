import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { preview } from 'vite';

const { chromium } = createRequire(import.meta.url)('playwright');
const prefix = '/Spectra/';
const resultsDir = 'test-results/website';
const results = [];
mkdirSync(resultsDir, { recursive: true });

async function check(name, run) {
  try {
    await run();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    throw error;
  }
}

const server = await preview({ mode: 'website', base: prefix, preview: { host: '127.0.0.1', port: 0 } });
try {
  const origin = server.resolvedUrls.local.find((url) => url.startsWith('http://127.0.0.1:'));
  assert.ok(origin, 'Production preview address could not be resolved');
  const browser = await chromium.launch({
    executablePath: process.env.SPECTRA_CHROMIUM_PATH || undefined,
    args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
  });
  try {
    const page = await browser.newPage({ viewport: { width: 1600, height: 960 } });
    const runtimeErrors = [];
    const developmentRequests = [];
    page.on('pageerror', (error) => runtimeErrors.push(error.message));
    page.on('request', (request) => {
      if (new URL(request.url()).pathname.includes('/__spectra/')) developmentRequests.push(request.url());
    });
    await check('the public website can retry a failed snapshot request', async () => {
      await page.route('**/repository.json', (route) => route.fulfill({ status: 503 }), { times: 1 });
      await page.goto(origin);
      await page.getByRole('alert').filter({ hasText: 'Could not load the Spectra repository snapshot (HTTP 503).' })
        .waitFor({ state: 'visible' });
      await page.getByRole('button', { name: /Spectra · public snapshot/ }).click();
      await page.getByText('Runtime · read-only website', { exact: true }).waitFor();
      await page.locator('canvas').first().waitFor({ state: 'visible' });
    });
    await check('the built website opens real source through keyboard search under the Pages path', async () => {
      assert.equal(new URL(page.url()).pathname, prefix);
      await page.keyboard.press('/');
      await page.keyboard.type('silk.ts');
      const hit = page.locator('#palette-list li').first();
      await hit.waitFor();
      assert.match(await hit.textContent(), /silk\.ts/);
      await page.keyboard.press('Enter');
      const source = page.getByRole('region', { name: 'Source of src/scene/silk.ts' });
      await source.waitFor();
      await source.locator('.view-lines').filter({ hasText: /Radiant\sAmber\sSilk/ }).waitFor();
      assert.deepEqual(runtimeErrors, []);
      assert.deepEqual(developmentRequests, []);
    });
    await check('published source is read-only and desktop agent controls are absent', async () => {
      const source = page.getByRole('region', { name: 'Source of src/scene/silk.ts' });
      assert.ok(await source.getByRole('button', { name: 'Edit', exact: true }).isDisabled());
      assert.equal(await page.getByRole('button', { name: 'Agent Connections', exact: true }).count(), 0);
      await page.screenshot({ path: `${resultsDir}/source.png` });
    });
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
  writeFileSync(`${resultsDir}/results.json`, JSON.stringify(results, null, 2));
}

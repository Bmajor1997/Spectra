/* global t */
// Security risks on the map, against a dev server: node e2e/risks.mjs http://127.0.0.1:1420 out/
// The findings are test data put into the app's own store. This checks what is drawn, by its pixels, and what can be
// done with it. That findings are kept, and closed only by a whole scan, is checked by the Rust tests.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [base = 'http://127.0.0.1:1420', out = 'test-results/risks'] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail && !ok ? ` · ${detail}` : ''}`);
};

async function open_page(options = {}) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, ...options });
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  await page.goto(`${base}/?repo=dev1`);
  await page.waitForSelector('.statusbar');
  await page
    .getByRole('button', { name: 'Continue later' })
    .click({ timeout: 2000 })
    .catch(() => {});
  await page.mouse.move(5, 5);
  await page.evaluate(async () => {
    const load = (m) => import(/* @vite-ignore */ `/src/${m}.ts`);
    const [s, r, l, sh, c] = await Promise.all(
      ['state/store', 'state/risks', 'state/lens', 'state/shell', 'guardian/center'].map(load),
    );
    const { repoId, model } = s.useSpectra.getState();
    window.t = {
      ...s,
      ...r,
      ...l,
      ...sh,
      ...c,
      files: model.nodes.filter((n) => n.kind === 'file').map((n) => n.path),
      find(list) {
        const findings = list.map(([path, risk], i) => ({
          path,
          line: i + 1,
          column: null,
          severity: 'error',
          message: `Test finding ${i + 1}`,
          code: 'Test: demo',
          security: true,
          risk,
          sinceMs: Date.now() - 60_000,
        }));
        const scans = [{ command: 'scan .', tool: 'Test scanner', atMs: Date.now(), findings }];
        r.useRiskFeed.setState({ repo: repoId, failed: false, scans });
      },
    };
  });
  return { page, errors };
}

const pixels = await browser.newPage();
/** The colour of the brightest red near a label's star, and how much red light there is around it. */
async function measure_red(page, name) {
  const el = page.locator('.risk-tag', { has: page.getByRole('button', { name }) });
  const [x, y] = (await el.evaluate((e) => e.style.transform)).match(/-?[\d.]+(?=px)/g).map(Number);
  const box = await page.locator('canvas').first().boundingBox();
  // Without the words: they are red beside it too.
  const clip = { x: box.x + x - 14, y: box.y + y - 14, width: 21, height: 21 };
  const png = (await page.screenshot({ clip })).toString('base64');
  return pixels.evaluate(async (data) => {
    const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const c = new OffscreenCanvas(img.width, img.height).getContext('2d');
    c.drawImage(img, 0, 0);
    const d = c.getImageData(0, 0, img.width, img.height).data;
    let sum = 0;
    let top = [0, 0, 0];
    for (let i = 0; i < d.length; i += 4) {
      const red = d[i] - (d[i + 1] + d[i + 2]) / 2;
      sum += Math.max(0, red);
      if (red > top[0] - (top[1] + top[2]) / 2) top = [d[i], d[i + 1], d[i + 2]];
    }
    return { sum, top };
  }, png);
}

/** Files that are drawn far enough apart to be told apart: one of each of four folders, else any. */
const pick_files = () => t.files.filter((f, i, all) => i % Math.max(1, Math.floor(all.length / 4)) === 0).slice(0, 4);
/**
 * Seconds on the pulse's own clock (render/SpatialScene), which goes on by 0.1 at most for each frame: on a slow machine
 * a pulse takes longer than the clock on the wall says.
 */
const start_clock = () => {
  window.pulseClock = 0;
  let last = performance.now();
  const tick = (now) => {
    window.pulseClock += Math.min(Math.max(0, now - last) / 1000, 0.1);
    last = now;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
const LEVELS = ['Low', 'Moderate', 'High', 'Critical'];

async function check_marks() {
  const { page, errors } = await open_page();
  check(
    'with no scan, the overview says that risks are not known',
    /not known/.test(await page.locator('.risk-summary').textContent()),
  );
  await page.evaluate(start_clock);
  const clock = () => page.evaluate(() => window.pulseClock);
  // One file alone, so that nothing else is near it: each severity in turn on the same star.
  const seen = {};
  for (const level of LEVELS) {
    await page.evaluate((l) => t.find([[t.files[0], l.toLowerCase()]]), level);
    const name = new RegExp(`Security Risk: ${level}`);
    await page.getByRole('button', { name }).waitFor();
    // Its fade from the colour before takes 1.4.
    const from = (await clock()) + 1.8;
    await page.waitForFunction((t) => window.pulseClock > t, from);
    const sums = [];
    let top = [0, 0, 0];
    while ((await clock()) < from + 6.5) {
      const l = await measure_red(page, name);
      sums.push(l.sum);
      if (l.top[0] > top[0]) top = l.top;
      await page.waitForTimeout(120);
    }
    seen[level] = { max: Math.max(...sums), min: Math.min(...sums), top };
  }
  const max = LEVELS.map((l) => seen[l].max);
  check(
    'each severity is brighter than the one below',
    max.every((v, i) => !i || v > max[i - 1] * 1.08),
    max.join(' '),
  );
  for (const l of LEVELS) {
    const { max, min, top } = seen[l];
    check(`${l}: it pulses and is never dark`, min < max * 0.93 && min > max * 0.2, `${min} to ${max}`);
    check(`${l}: it is red, not orange or pink`, Math.max(top[1], top[2]) < top[0] * 0.35, top.join());
  }
  const label = page.locator('.risk-tag__label').first();
  const still = await label.evaluate((e) => getComputedStyle(e).opacity + getComputedStyle(e).animationName);
  check('the words do not pulse', still === '1none', still);
  // Resolved: only now does it have its own colour again.
  const spot = await page
    .locator('.risk-tag')
    .first()
    .evaluate((e) => e.style.transform);
  await page.evaluate(() => t.find([]));
  await page.waitForTimeout(2200);
  check('a resolved risk has no label', (await page.locator('.risk-tag').count()) === 0);
  await page.evaluate(() => t.find([[t.files[0], 'low']]));
  await page.locator('.risk-tag__label').first().waitFor();
  await page.waitForTimeout(300);
  check(
    'a risk does not move its star',
    spot ===
      (await page
        .locator('.risk-tag')
        .first()
        .evaluate((e) => e.style.transform)),
  );
  check('no errors from the pulse', !errors.length, errors.join(' | '));
  await page.close();
}

async function check_controls() {
  const { page, errors } = await open_page();
  await page.evaluate((f) => {
    const [a, b, c, d] = new Function(`return (${f})()`)();
    t.find([
      [a, 'critical'],
      [a, 'high'],
      [b, 'high'],
      [c, 'moderate'],
      [d, 'low'],
    ]);
  }, String(pick_files));
  await page.locator('.risk-tag__label').first().waitFor();
  await page.waitForTimeout(1500);
  const summary = page.locator('.risk-summary');
  check(
    'the overview counts the whole repository',
    /5 unresolved security risks: 1 critical, 2 high, 1 moderate, 1 low/.test(await summary.getAttribute('title')),
  );
  await page.screenshot({ path: `${out}/map.png` });
  const worst = page.getByRole('button', { name: /critical, 1 high/ }).first();
  await worst.focus();
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Tab');
  const card = page.locator('.risk-card');
  check('keyboard focus opens its card', /1 critical, 1 high/.test(await card.innerText().catch(() => '')));
  await page.screenshot({ path: `${out}/card.png` });
  await worst.evaluate((e) => e.click());
  const panel = page.getByRole('dialog', { name: 'Security risks' });
  check('several risks open their list', /2 at .* of 5 in the repository/s.test(await panel.innerText()));
  const only = panel.getByRole('button', { name: 'Only these on the map' });
  await only.click();
  const place = await page.locator('.mapfilter').innerText();
  check(
    'the map can be narrowed to the risks of that place',
    /Showing 1 file .*Not in it: 1 high, 1 moderate, 1 low/s.test(place) &&
      (await only.getAttribute('aria-pressed')) === 'true',
    place,
  );
  await only.click();

  await panel.getByRole('button', { name: /^All/ }).click();
  check('all are listed', (await panel.locator('.risk-row').count()) === 5);
  await panel.getByRole('button', { name: /^High \d+$/ }).click();
  check('one severity is listed alone', (await panel.locator('.risk-row').count()) === 2);
  await panel.getByRole('button', { name: /^High \d+$/ }).click();
  const at = () => page.evaluate(() => t.useSpectra.getState().selected);
  await panel.getByRole('button', { name: 'Most serious' }).click();
  const first = await at();
  // The next is in the same file, the one after it is not.
  for (let i = 0; i < 2; i++) await panel.getByRole('button', { name: 'Next', exact: true }).click();
  check('locating goes from one to the next', first !== null && first !== (await at()));
  await panel.getByRole('button', { name: 'Security focus' }).click();
  check('security focus is on', await page.evaluate(() => t.useLens.getState().focusRisks));
  await panel.getByRole('button', { name: /^Low \d+$/ }).click();
  await panel.getByRole('button', { name: 'Only these on the map' }).click();
  await panel.getByRole('button', { name: 'Show all places' }).click();
  await page.waitForTimeout(2300);
  const note = await page.locator('.mapfilter').innerText();
  check(
    'a filter says which risks it leaves out',
    /1 low|1 file.*Not in it: 1 critical, 2 high, 1 moderate/s.test(note) && /1 critical/.test(note),
    note,
  );
  const shown = await page.locator('.risk-tag__label').evaluateAll((l) => l.map((e) => e.textContent).join(' | '));
  check('and a critical risk stays marked, on what is still drawn', /Critical/.test(shown), shown);
  const folder = page.getByRole('button', { name: /inside · Critical/ }).first();
  if (await folder.count()) {
    await folder.hover();
    await page.waitForTimeout(200);
    check(
      'a folder that stands for its files is not called vulnerable',
      /Nothing is wrong with the folder itself/.test(await card.innerText()),
    );
  } else check('a folder stands for files that are not drawn', false, shown);
  await page.screenshot({ path: `${out}/filtered.png` });
  await page.evaluate(() => {
    t.useLens.getState().set_filter('all');
    t.useLens.setState({ focusRisks: false });
    t.useSpectra.getState().overview();
  });

  await panel.getByRole('button', { name: /^All/ }).click();
  await panel.locator('.risk-row').first().click();
  await page
    .waitForFunction(() => t.useShell.getState().workspace === 'guardian', null, { timeout: 10_000 })
    .catch(() => {});
  const where = await page.evaluate(
    () => `${t.useShell.getState().workspace} ${t.useCenter.getState().section} ${t.useCenter.getState().incident}`,
  );
  check('a line opens its incident in Guardian', /^guardian Threats and Incidents scan:/.test(where), where);
  check('leaving the list or the view resolves nothing', /5 unresolved/.test(await summary.getAttribute('title')));

  // More than are drawn at once can all be reached.
  await page.evaluate(() => {
    t.find(Array.from({ length: 230 }, () => [t.files[0], 'high']));
    t.useShell.getState().go('explorer');
    t.useRiskList.setState({ open: true, only: null, level: null });
  });
  for (const n of [100, 30]) await panel.getByRole('button', { name: new RegExp(`^Show ${n} more`) }).click();
  check('every one of a long list can be reached', (await panel.locator('.risk-row').count()) === 230);
  await page.evaluate(() => {
    t.find([[t.files[0], 'high']]);
    t.useRiskList.setState({ open: false });
  });

  // The same facts without the map.
  await page.evaluate(() => t.useShell.getState().go('explorer'));
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  check('the list view has them too', (await page.locator('.maplist .risk-word').count()) > 0);
  await page.getByRole('radio', { name: 'Map', exact: true }).click();
  // Another repository has its own.
  await page.goto(`${base}/?repo=dev0`);
  await page.waitForSelector('.statusbar');
  await page.waitForTimeout(500);
  check('another repository starts without them', (await page.locator('.risk-tag').count()) === 0);
  check('no errors in use', !errors.length, errors.join(' | '));
  await page.close();
}

async function check_reduced_motion() {
  const { page, errors } = await open_page({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    t.useSpectra.getState().set_prefs({ reducedMotion: true });
    t.find([[t.files[0], 'critical']]);
  });
  const name = /Security Risk: Critical/;
  await page.getByRole('button', { name }).waitFor();
  await page.waitForTimeout(1200);
  const sums = [];
  for (let i = 0; i < 8; i++) {
    sums.push((await measure_red(page, name)).sum);
    await page.waitForTimeout(250);
  }
  check(
    'with reduced motion it glows and does not pulse',
    Math.min(...sums) > 0 && Math.max(...sums) === Math.min(...sums),
    sums.join(' '),
  );
  await page.screenshot({ path: `${out}/still.png` });
  check('no errors with reduced motion', !errors.length, errors.join(' | '));
  await page.close();
}

await Promise.all([check_marks(), check_controls(), check_reduced_motion()]);
await browser.close();
console.log(failed ? `${failed} FAILED` : 'RISKS OK');
process.exit(failed ? 1 : 0);

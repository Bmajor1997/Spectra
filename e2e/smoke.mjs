// End-to-end smoke test against the browser dev bridge (real repositories,
// real Rust indexer). Usage:
//   SPECTRA_DEV_REPOS=... npm run dev   (in another shell)
//   node e2e/smoke.mjs [baseUrl] [outDir]
// Verifies: startup without console errors, WebGL scene renders, search +
// fly-to, breadcrumb navigation, folder semantic zoom, source view, back
// navigation, keyboard overview, and distinct geometry across repositories.
import { createRequire } from 'node:module';
// CommonJS resolution so a globally provided Playwright (NODE_PATH) also works.
const { chromium } = createRequire(import.meta.url)('playwright');
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const base = process.argv[2] ?? 'http://127.0.0.1:1420';
const out = process.argv[3] ?? 'test-results/e2e';
fs.mkdirSync(out, { recursive: true });

const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
};

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 960 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const repos = await (await fetch(`${base}/__spectra/repos`)).json();
assert.ok(repos.some((repo) => repo.id === 'dev0'), 'Expected the Spectra checkout as the first repository');
const signatures = new Map();

let firstRun = true;
for (const repo of repos) {
  await page.goto(`${base}/?repo=${repo.id}`);
  await page.waitForSelector('canvas', { timeout: 20000 });
  if (firstRun) {
    // A fresh profile opens the guided setup (brief §33); Continue later pauses it for later starts.
    firstRun = false;
    const guide = page.getByRole('dialog', { name: 'Welcome to Spectra' });
    check('first run opens the setup guide', await guide.isVisible().catch(() => false));
    await page.getByRole('button', { name: 'Continue later' }).click();
    check('Continue later closes the guide', await guide.isHidden());
    check('a fresh profile starts in the new layout', await page.locator('.titlebar').isVisible());
    // The classic layout first; the choice is remembered for the loads below.
    await page.keyboard.press('Control+k');
    await page.keyboard.type('classic layout');
    await page.keyboard.press('Enter');
    await page.waitForSelector('.sidebar');
  }
  await page.waitForSelector('.statusbar');
  await page.waitForTimeout(2500); // let ignition animation settle
  const status = await page.textContent('.statusbar');
  check(`${repo.name}: renders scene`, /folders/.test(status ?? ''), status?.replace(/\s+/g, ' ').slice(0, 90));
  // WebGL buffers are not preserved, so analyse a real screenshot instead.
  const shot = (await page.locator('canvas').screenshot()).toString('base64');
  const pixels = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const g = document.createElement('canvas');
    g.width = 400; g.height = 240;
    const ctx = g.getContext('2d');
    ctx.drawImage(img, 0, 0, 400, 240);
    const d = ctx.getImageData(0, 0, 400, 240).data;
    let lit = 0, amber = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] + d[i + 1] + d[i + 2] > 120) lit++;
      if (d[i] > d[i + 2] + 18 && d[i] > 40) amber++;
    }
    return { lit, amber };
  }, shot);
  check(`${repo.name}: stars and silk are drawn`, pixels.lit > 5 && pixels.amber > 0, JSON.stringify(pixels));
  signatures.set(repo.id, await (await fetch(`${base}/__spectra/scene?repo=${repo.id}`)).json().then((s) => ({
    n: s.nodes.length,
    r: s.stats.radius.toFixed(1),
    first: s.nodes.slice(1, 4).map((n) => n.pos.map((v) => v.toFixed(1)).join(',')).join('|'),
  })));
  await page.screenshot({ path: path.join(out, `${repo.name}-overview.png`) });
}

const sigs = [...signatures.values()].map((s) => JSON.stringify(s));
if (process.env.CI) assert.ok(sigs.length >= 2, 'CI requires two indexed repositories');
check('distinct geometry per repository', new Set(sigs).size === sigs.length, JSON.stringify([...signatures]));
const missing = await fetch(`${base}/__spectra/scene?repo=dev9999`);
check('unknown repository is refused', missing.status === 404);
const unreadable = await fetch(`${base}/__spectra/read?repo=dev0&path=missing-smoke-fixture.ts`);
check('missing source returns an error', unreadable.status === 400 && typeof (await unreadable.json()).error === 'string');

// Interaction flow on the Spectra repository itself.
await page.goto(`${base}/?repo=dev0`);
await page.waitForSelector('canvas');
await page.waitForTimeout(1500);
await page.keyboard.press('/');
await page.keyboard.type('silk.ts');
await page.waitForSelector('#palette-list li');
const firstHit = await page.textContent('#palette-list li');
check('search finds file by name', /silk\.ts/.test(firstHit ?? ''), firstHit ?? '');
await page.keyboard.press('Enter');
await page.waitForTimeout(2200);
const crumbs = await page.$$eval('.crumb', (b) => b.map((x) => x.textContent));
check('fly-to updates breadcrumbs', crumbs.join('/').includes('scene/silk.ts') || crumbs.join('/').includes('silk.ts'), crumbs.join(' / '));
await page.waitForSelector('.monaco-editor', { timeout: 20000 });
// Monaco can mount before its virtualized first lines have been painted.
await page.waitForFunction(() => /Radiant\sAmber\sSilk/.test(
  document.querySelector('.source__body .view-lines')?.textContent ?? ''
), undefined, { timeout: 20000 });
const code = (await page.textContent('.source__body .view-lines'))?.replace(/\u00a0/g, ' ');
check('selecting a file star opens its source', /Radiant\sAmber\sSilk/.test(code ?? ''), (await page.textContent('.source__path')) ?? '');
await page.screenshot({ path: path.join(out, 'source-view.png') });

await page.keyboard.press('Escape');
await page.click('.crumb >> nth=1');
await page.waitForTimeout(2000);
const tree = await page.$$eval('.tree__name', (n) => n.map((x) => x.textContent));
check('folder focus reveals children in navigator', tree.length > 0, tree.slice(0, 6).join(', '));
await page.screenshot({ path: path.join(out, 'folder-focus.png') });

await page.keyboard.press('Alt+ArrowLeft');
await page.waitForTimeout(1500);
const afterBack = await page.$$eval('.crumb', (b) => b.map((x) => x.textContent));
check('back navigation', afterBack.length >= 2, afterBack.join(' / '));
await page.keyboard.press('Home');
await page.waitForTimeout(1800);
const home = await page.$$eval('.crumb', (b) => b.length);
check('Home returns to overview', home === 1, String(home));
await page.locator('.tree__name', { hasText: /^README\.md$/ }).first().click({ button: 'right' });
await page.getByRole('menuitem', { name: 'What changed' }).click();
await page.waitForSelector('.source__path');
await page.waitForTimeout(1500); // the camera's arrival must not turn it back into the text
const pill = await page.textContent('.source .mode-pill');
check('What changed in a menu shows the changes of a file that was not open', pill === 'What changed', pill ?? '');
await page.keyboard.press('Escape');
await page.keyboard.press('Home');
await page.waitForTimeout(1500);

const fps = await page.textContent('.statusbar');
check('frame rate is measured', /\d+ fps/.test(fps ?? ''), (fps ?? '').match(/\d+ fps/)?.[0] ?? '');

await page.setViewportSize({ width: 800, height: 640 });
await page.waitForFunction(() => {
  const canvas = document.querySelector('canvas');
  return canvas && canvas.clientWidth > 0 && canvas.clientHeight > 0 && canvas.clientWidth <= 800;
});
check('scene remains visible in a compact viewport', await page.locator('canvas').isVisible());

const alternate = repos.find((repo) => repo.id !== 'dev0');
if (alternate) {
  await page.getByTitle('Switch repository', { exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Switch repository' });
  await dialog.getByLabel('Find a repository').fill(alternate.name);
  await dialog.getByRole('button').filter({ hasText: alternate.path }).click();
  await page.locator('.switcher__current').filter({ hasText: alternate.name }).waitFor();
  await page.locator('canvas').waitFor();
  check('switches repositories through the library', (await page.locator('.switcher__current').textContent()) === alternate.name);
}

// The new layout, the default: the map stays beside every view.
await page.setViewportSize({ width: 1440, height: 900 });
await page.goto(`${base}/?repo=dev0`);
await page.waitForSelector('canvas');
await page.keyboard.press('Control+k');
await page.keyboard.type('new layout');
await page.keyboard.press('Enter');
await page.waitForSelector('.titlebar');
const map_shown = () => page.evaluate(() => {
  const r = document.querySelector('canvas').getBoundingClientRect();
  const panel = [...document.querySelectorAll('.ws-page')].find((e) => e.offsetParent);
  return r.width > 300 && (!panel || panel.getBoundingClientRect().left >= r.right - 2);
});
const seen = [];
for (const [key, title] of [['2', 'Agents'], ['3', 'Review'], ['4', 'History'], ['5', 'Guardian'], ['1', 'Explorer']]) {
  await page.keyboard.press(`Alt+${key}`);
  await page.waitForFunction((t) => document.querySelector('.viewbar__title')?.textContent === t, title);
  await page.waitForTimeout(400);
  if (await map_shown()) seen.push(title);
}
check('new layout: the map stays beside all five views', seen.length === 5, seen.join(', '));
await page.keyboard.press('Alt+3');
await page.getByRole('radio', { name: 'Full' }).click();
await page.keyboard.press('/');
await page.keyboard.type('silk.ts');
await page.waitForSelector('#palette-list li');
await page.keyboard.press('Enter');
await page.waitForSelector('.source__path');
check('new layout: a file found from a full-width view opens in Explorer', (await page.textContent('.viewbar__title')) === 'Explorer');
await page.keyboard.press('Alt+3');
await page.getByRole('radio', { name: 'Half' }).click();
await page.locator('.crumb').first().click();
await page.waitForTimeout(600);
check('new layout: moving the map to a folder keeps the open view', (await page.textContent('.viewbar__title')) === 'Review');
await page.screenshot({ path: path.join(out, 'new-layout-review.png') });
for (const width of [1100, 700]) {
  await page.setViewportSize({ width, height: 700 });
  await page.waitForTimeout(400);
  const cut = await page.evaluate(() => [...document.querySelectorAll('.titlebar, .viewbar, .rail, .ws-page')].filter((e) => e.offsetParent && e.scrollWidth > e.clientWidth + 1).map((e) => e.className));
  const controls = await page.evaluate(() => ['.attention > button', '.tb-guardian__open'].every((s) => { const r = document.querySelector(s).getBoundingClientRect(); return r.width > 0 && r.right <= innerWidth; }));
  check(`new layout: nothing is cut off at ${width} px, with Guardian and Attention in reach`, !cut.length && controls, cut.join(' | '));
}
// Small window (700 px): the panel covers the map, so what lives by the map must bring it back.
const on_top = (sel) => page.evaluate((q) => {
  const e = document.querySelector(q);
  if (!e) return false;
  const r = e.getBoundingClientRect();
  return e.contains(document.elementFromPoint(r.left + r.width * 0.7, r.top + r.height * 0.5));
}, sel);
await page.keyboard.press('Control+Shift+M');
await page.waitForTimeout(300);
check('new layout: Problems opened from a covering panel is on screen', await on_top('.problems'));
await page.keyboard.press('Control+Shift+M');
await page.keyboard.press('Alt+4');
await page.getByRole('button', { name: 'Replay', exact: true }).click();
await page.waitForTimeout(400);
check('new layout: Replay keeps its map in a small window', (await on_top('.rp-dock')) && (await page.evaluate(() => !document.querySelector('.workspace__explorer').inert)));
await page.setViewportSize({ width: 1280, height: 800 });
await page.keyboard.press('Alt+3');
await page.locator('.titlebar .search').click();
await page.keyboard.type('silkMaterial');
await page.locator('#palette-list').getByText('in the text of files').click();
check('new layout: the search box finds text, over the panel', await on_top('.find'));
await page.waitForSelector('.find__match');
check('new layout: and looks for it at once', true);
await page.getByRole('button', { name: 'Close search' }).click();
const branch = await page.locator('.tb-branch').textContent();
check('new layout: the title bar says which branch is open', !!branch?.trim(), branch ?? '');
await page.evaluate(() => document.activeElement?.blur());
await page.keyboard.press('Enter');
await page.waitForTimeout(200);
check('new layout: Enter with nothing focused stays in the view', (await page.textContent('.viewbar__title')) === 'Review');
await page.getByRole('radio', { name: 'Full' }).click();
await page.keyboard.press('Control+k');
await page.keyboard.type('Open problems and checks');
await page.keyboard.press('Enter');
await page.waitForTimeout(300);
check('new layout: the palette opens Problems where it can be seen', await on_top('.problems'));
await page.keyboard.press('Control+Shift+M');
await page.keyboard.press('Alt+3');
await page.getByRole('radio', { name: 'Half' }).click();
await page.evaluate(() => document.activeElement?.blur());
await page.keyboard.press('Escape');
await page.keyboard.press('Alt+1');
check('new layout: Escape beside a panel leaves the open file alone', await page.locator('.source__path').isVisible());
await page.setViewportSize({ width: 1440, height: 900 });
// The map as a list: the same selection, reached with the keyboard alone.
await page.getByRole('radio', { name: 'List', exact: true }).click();
const mapTree = page.getByRole('tree', { name: /^Files and folders of/ });
await mapTree.focus();
await page.keyboard.press('Home');
await page.keyboard.press('ArrowDown');
const before = await mapTree.getByRole('treeitem').count();
const closed = (await mapTree.locator('[aria-selected="true"]').getAttribute('aria-expanded')) === 'false';
await page.keyboard.press(closed ? 'ArrowRight' : 'ArrowLeft');
await page.waitForTimeout(100);
const after = await mapTree.getByRole('treeitem').count();
check('the list opens and closes folders from the keyboard', closed ? after > before : after < before, `${before} to ${after} rows`);
const activeRow = await mapTree.evaluate((t) => document.getElementById(t.getAttribute('aria-activedescendant'))?.getAttribute('aria-selected'));
check('the list tells a screen reader which row is active', activeRow === 'true');
// Closing the folder that holds the selected file: the folder is the active line, not nothing.
const srcRow = mapTree.locator('[aria-level="2"]').filter({ has: page.locator('.maplist__name', { hasText: /^src$/ }) });
await srcRow.click();
await page.waitForTimeout(100);
if ((await srcRow.getAttribute('aria-expanded')) === 'false') await srcRow.locator('.maplist__twist').click();
await page.keyboard.press('ArrowDown');
const inside = (await srcRow.getAttribute('aria-selected')) === 'false';
await srcRow.locator('.maplist__twist').click();
await page.waitForTimeout(100);
check('closing a folder keeps the place in the list', inside && (await srcRow.getAttribute('aria-selected')) === 'true');
// The filter holds for the map and its list, says so, and goes away again.
const total = await mapTree.locator('[role="treeitem"]').count();
await page.locator('.viewmenu > summary').click();
await page.getByRole('radio', { name: 'Agents', exact: true }).click();
await page.keyboard.press('Escape');
const filtered = await mapTree.locator('[role="treeitem"]').count();
check('the filter shows only what agents went to, and says so', filtered < total && (await on_top('.mapfilter')), `${total} to ${filtered} rows, ${(await page.textContent('.mapfilter'))?.slice(0, 40)}`);
await page.getByRole('button', { name: 'Show everything' }).click();
check('the whole repository comes back', (await mapTree.locator('[role="treeitem"]').count()) === total && (await page.locator('.mapfilter').count()) === 0);
await page.reload();
await page.waitForSelector('.maplist');
check('the list is remembered', await page.getByRole('radio', { name: 'List', exact: true }).isChecked());
await page.getByRole('radio', { name: 'Map', exact: true }).click();
check('the map comes back', (await page.locator('.maplist').count()) === 0 && (await page.locator('canvas').isVisible()));
await page.keyboard.press('Alt+4');
for (const [tab, title] of [['Conversations', 'Conversations'], ['Files', 'Files'], ['Decisions', 'Decisions'], ['Timeline', 'Timeline']]) {
  await page.locator('.viewbar__tabs').getByRole('button', { name: tab, exact: true }).click();
  await page.waitForTimeout(100);
  const h = await page.locator('.ws-page .page__title').textContent();
  check(`History has a tab for ${tab}`, h === title, h ?? '');
}
await page.keyboard.press('Control+k');
await page.keyboard.type('classic layout');
await page.keyboard.press('Enter');
check('returns to the classic layout', await page.locator('.sidebar').isVisible());

check('no console or page errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();
fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(results, null, 2));
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} checks passed`);
process.exit(failed ? 1 : 0);

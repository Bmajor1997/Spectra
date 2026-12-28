// Accessibility gate for the browser build: axe-core on every sidebar page and the
// main overlays, in the standard and the high-contrast theme (master brief §38, §40).
// Usage, with the dev server running as for e2e/smoke.mjs:
//   node e2e/a11y.mjs [baseUrl] [outDir]
// Playwright and axe-core are resolved through NODE_PATH: CI installs both outside the
// project, as for the smoke test. They are test tools, not dependencies of Spectra.
// Fails on any WCAG 2.0/2.1 A or AA violation. Best-practice rules are reported, and
// fail too, except the one accepted in docs/ACCESSIBILITY_AUDIT.md.
import { createRequire } from 'node:module';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const axeSource = fs.readFileSync(require.resolve('axe-core/axe.min.js'), 'utf8');

const base = process.argv[2] ?? 'http://127.0.0.1:1420';
const out = process.argv[3] ?? 'test-results/a11y';
fs.mkdirSync(out, { recursive: true });

const PAGES = [
  'Overview',
  'Live Explorer',
  'Communication',
  'Editor Genesis',
  'Source Control',
  'Mission Control',
  'Guardian',
  'Agent Connections',
  'Activity Timeline',
  'Past Conversations',
  'File History',
  'Decisions',
  'Replay',
  'Notifications',
  'Settings',
];
// A context menu is a pop-up outside the page landmarks (accepted in the audit).
const ACCEPTED = { 'Context menu': ['region'] };

const browser = await chromium.launch({
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: 1600, height: 960 }, deviceScaleFactor: 1 });
const report = {};
let failures = 0;

async function audit(label) {
  await page.addScriptTag({ content: axeSource });
  const violations = await page.evaluate(async () => {
    // eslint-disable-next-line no-undef
    const r = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'] },
      resultTypes: ['violations'],
    });
    return r.violations.map((v) => ({
      id: v.id,
      impact: v.impact,
      help: v.help,
      targets: v.nodes.map((n) => n.target.join(' ')),
    }));
  });
  const accepted = ACCEPTED[label.replace(/^High contrast · /, '')] ?? [];
  const failing = violations.filter((v) => !accepted.includes(v.id));
  report[label] = violations;
  failures += failing.length;
  console.log(
    `${failing.length ? 'FAIL' : 'PASS'}  ${label}${violations.length ? `  — ${violations.map((v) => v.id).join(', ')}` : ''}`,
  );
  for (const v of failing) console.log(`      [${v.impact}] ${v.id}: ${v.help} — ${v.targets.slice(0, 3).join(' | ')}`);
  if (failing.length) await page.screenshot({ path: `${out}/${label.replace(/\W+/g, '_')}.png` });
}

const nav = () => page.getByRole('navigation', { name: 'Spectra' });

await page.goto(`${base}/?repo=dev0`);
await page.waitForSelector('canvas', { timeout: 30000 });
const later = page.getByRole('button', { name: 'Continue later' });
if (await later.isVisible().catch(() => false)) {
  await audit('Setup guide');
  // In a short window the guide's text scrolls, so its buttons are never cut off.
  const { width, height } = page.viewportSize();
  await page.setViewportSize({ width: 800, height: 480 });
  await page.locator('.ob-step').nth(2).click();
  const [box, body] = await Promise.all([page.locator('.ob').boundingBox(), page.locator('.ob-body').boundingBox()]);
  const cut = body.y + body.height > box.y + box.height;
  failures += cut ? 1 : 0;
  console.log(`${cut ? 'FAIL' : 'PASS'}  the setup guide scrolls in a short window`);
  await page.setViewportSize({ width, height });
  await later.click();
}
await page.waitForTimeout(1500);
// The classic layout first; the new one, the default, follows below.
await page.keyboard.press('Control+k');
await page.keyboard.type('classic layout');
await page.keyboard.press('Enter');
await page.waitForSelector('.sidebar');

for (const contrast of [false, true]) {
  const prefix = contrast ? 'High contrast · ' : '';
  if (contrast) {
    await page.keyboard.press('Control+k');
    await page.keyboard.type('High contrast');
    await page.keyboard.press('Enter');
    await page.waitForTimeout(500);
    if (!(await page.evaluate(() => document.documentElement.classList.contains('hc')))) {
      console.log('FAIL  the high-contrast theme could not be turned on from the command palette');
      failures++;
    }
  }
  for (const name of PAGES) {
    const button =
      name === 'Settings'
        ? nav().getByRole('button', { name: 'Settings' })
        : nav()
            .getByRole('button', { name: new RegExp(`^${name}`) })
            .first();
    await button.click();
    // A page loaded on first use shows "Loading …" until it is ready: audit what follows.
    await page.waitForFunction(
      () => ![...document.querySelectorAll('.page__lead')].some((p) => /^Loading /.test(p.textContent ?? '')),
      null,
      { timeout: 15000 },
    );
    await page.waitForTimeout(1000);
    await audit(prefix + name);
    if (name === 'Settings') await page.keyboard.press('Escape');
  }
  if (!contrast) {
    // Overlays: the command palette and the keyboard shortcuts sheet.
    await page.keyboard.press('Control+k');
    await page.waitForTimeout(400);
    await audit('Command palette');
    await page.keyboard.press('Escape');
    await page.keyboard.press('?');
    await page.waitForTimeout(400);
    await audit('Keyboard shortcuts');
    await page.keyboard.press('Escape');
  }
}

// The new layout: every tab of every view, in the high-contrast theme left on above, then the standard one.
await page.keyboard.press('Control+k');
await page.keyboard.type('new layout');
await page.keyboard.press('Enter');
await page.waitForSelector('.titlebar');
for (const contrast of [true, false]) {
  const prefix = `New layout${contrast ? ', high contrast' : ''} · `;
  if (!contrast) {
    await page.keyboard.press('Control+k');
    await page.keyboard.type('Standard contrast');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => !document.documentElement.classList.contains('hc'));
  }
  for (const key of ['1', '2', '3', '4', '5']) {
    await page.keyboard.press(`Alt+${key}`);
    const tabs = page.locator('.viewbar__tab');
    for (let i = 0; i < Math.max(1, await tabs.count()); i++) {
      if (await tabs.count()) await tabs.nth(i).click();
      await page.waitForFunction(
        () => ![...document.querySelectorAll('.page__lead')].some((p) => /^Loading /.test(p.textContent ?? '')),
      );
      await page.waitForTimeout(400);
      await audit(prefix + (await page.textContent('.viewbar__title')) + ((await tabs.count()) ? ` · ${await tabs.nth(i).textContent()}` : ''));
    }
  }
  await page.keyboard.press('Alt+1');
  await page.locator('.viewbar__tab').first().click();
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  await audit(prefix + 'The map as a list');
  await page.getByRole('radio', { name: 'Map', exact: true }).click();
  await page.locator('.attention > button').click();
  await audit(prefix + 'Attention');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+,');
  await audit(prefix + 'Settings');
  for (const name of ['Notifications', 'History', 'Agents and Guardian', 'Keyboard shortcuts']) {
    await page.locator('.settings__nav').getByRole('button', { name }).click();
    await audit(`${prefix}Settings · ${name}`);
  }
  await page.keyboard.press('Control+,');
  await page.locator('.viewmenu summary').click();
  await audit(prefix + 'View menu');
  await page.getByRole('radio', { name: 'Changed', exact: true }).click();
  await page.waitForSelector('.mapfilter');
  await audit(prefix + 'Showing only changed files');
  await page.getByRole('radio', { name: 'Everything', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.evaluate(async () => {
    const [r, st] = await Promise.all(['risks', 'store'].map((m) => import(/* @vite-ignore */ `/src/state/${m}.ts`)));
    const { repoId, model } = st.useSpectra.getState();
    const findings = model.nodes
      .filter((n) => n.kind === 'file')
      .slice(0, 4)
      .map((n, i) => ({
        path: n.path,
        line: 1,
        column: null,
        severity: 'error',
        message: `Test finding ${i + 1}`,
        code: 'Test: demo',
        security: true,
        risk: ['low', 'moderate', 'high', 'critical'][i],
        sinceMs: Date.now(),
      }));
    const scans = [{ command: 'scan .', tool: 'Test scanner', atMs: Date.now(), findings }];
    r.useRiskFeed.setState({ repo: repoId, failed: false, scans });
  });
  await page.locator('.risk-tag__label').first().waitFor();
  await audit(prefix + 'Security risks on the map');
  await page.locator('.risk-summary').click();
  await audit(prefix + 'The list of security risks');
  await page.keyboard.press('Escape');
}

fs.writeFileSync(`${out}/axe.json`, JSON.stringify(report, null, 1));
await browser.close();
console.log(
  failures ? `ACCESSIBILITY FAILED: ${failures} violation(s)` : `ACCESSIBILITY OK: ${Object.keys(report).length} views`,
);
process.exit(failures ? 1 : 0);

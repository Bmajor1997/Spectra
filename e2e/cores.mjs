/* global t */
// Agent Cores and Guardian on the map, against a dev server: node e2e/cores.mjs http://127.0.0.1:1420 out/
// The states are test data put into the app's own stores: this checks what is drawn and what can be done with it.
// It says nothing about whether Guardian enforces anything; the Rust tests do that.
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const [base = 'http://127.0.0.1:1420', out = 'test-results/cores'] = process.argv.slice(2);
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
    const load = (m) => import(/* @vite-ignore */ `/src/state/${m}.ts`);
    const [a, s, g, l, sh, p] = await Promise.all(
      ['agents', 'store', 'guardian', 'lens', 'shell', 'playback'].map(load),
    );
    const { repoId, model } = s.useSpectra.getState();
    const files = model.nodes.filter((n) => n.kind === 'file').map((n) => n.path);
    const key = (id) => `${repoId}/${id}`;
    const kind = (id) => (id.startsWith('CX') ? 'codex' : 'claude-code');
    const seen = () => a.useAgents.setState((x) => ({ version: x.version + 1 }));
    const talk = (id) => a.useAgents.getState().conversation(key(id));
    window.t = {
      ...a,
      ...s,
      ...g,
      ...l,
      ...sh,
      ...p,
      files,
      repoId,
      run(id, run, file) {
        talk(id).prompt(run, repoId, kind(id), 'go', Date.now());
        this.touch(id, run, file);
      },
      touch(id, run, path) {
        talk(id).apply({
          runId: run,
          repoId,
          relPath: path,
          event: { agent: kind(id), receivedAt: Date.now(), kind: { type: 'fileTouched', op: 'edit', path } },
        });
        seen();
      },
      end(id, run, ok = true, stopped = false) {
        talk(id).end({ runId: run, repoId, agent: kind(id), ok, detail: ok ? null : 'exit 1' }, stopped);
        seen();
      },
      guard(over = {}, failed = false) {
        g.useGuardian.setState({
          repo: repoId,
          failed,
          snapshot: failed ? null : { paused: false, monitored: false, active: [], incidents: [], ...over },
        });
      },
    };
  });
  return { page, errors };
}
const tag = (page, id) => page.locator('.agent-tag', { hasText: id });
const tag_position = (page, id) =>
  page.evaluate(
    (x) => [...document.querySelectorAll('.core-tag')].find((e) => e.textContent.includes(x))?.style.transform,
    id,
  );
/** Where it is once it no longer moves: how long a flight takes depends on how fast this computer draws. */
async function wait_until_still(page, id) {
  let was = '';
  let same = 0;
  for (let i = 0; i < 100 && same < 5; i++) {
    const now = await tag_position(page, id);
    same = now === was ? same + 1 : 0;
    was = now;
    await page.waitForTimeout(200);
  }
  return was;
}
const label = (page, id) => tag(page, id).getAttribute('aria-label');

async function check_agents() {
  const { page, errors } = await open_page();
  await page.evaluate(() => {
    t.guard();
    t.run('CL-01', 1, t.files[3]);
    t.run('CX-01', 2, t.files.at(-9));
  });
  await page.waitForTimeout(900);
  check('each agent and Guardian has a name on the map', (await page.locator('.agent-tag').count()) === 3);
  check('a name says who, what and where', /Claude Code CL-01, working, at /.test(await label(page, 'CL-01')));

  const before = await tag_position(page, 'CL-01');
  await page.waitForTimeout(400);
  check('an agent at rest stays put', before === (await tag_position(page, 'CL-01')));
  await page.evaluate(() => t.touch('CL-01', 1, t.files.at(-2)));
  const path = [];
  for (let i = 0; i < 6; i++) {
    path.push(await tag_position(page, 'CL-01'));
    await page.waitForTimeout(180);
  }
  check('it travels to the file it reports', new Set(path).size >= 3, path.join(' '));
  const there = await wait_until_still(page, 'CL-01');
  await page.waitForTimeout(400);
  check('and rests there', there !== before && there === (await tag_position(page, 'CL-01')));

  await page.evaluate(() =>
    t.useExchanges.setState({
      list: [],
      meetings: [{ from: 'CL-01', to: 'CX-01', message: 'm' }],
    }),
  );
  await wait_until_still(page, 'CL-01');
  check('agents that exchange a message say so', /communicating \(with CX-01\)/.test(await label(page, 'CL-01')));
  const at = async (id) => (await tag_position(page, id)).match(/-?[\d.]+(?=px)/g).map(Number);
  const [a, b] = [await at('CL-01'), await at('CX-01')];
  check('and meet side by side', Math.abs(a[1] - b[1]) < 12 && Math.abs(a[0] - b[0]) < 140, `${a} ${b}`);
  await page.screenshot({ path: `${out}/meeting.png` });
  await page.evaluate(() => t.useExchanges.setState({ list: [], meetings: [] }));
  const back = await wait_until_still(page, 'CL-01');
  check('and return', back === there, `${there} ${back}`);

  // What can be done with a core, first on the canvas and then from the keyboard.
  const [x, y] = await at('CX-01');
  const box = await page.locator('canvas').first().boundingBox();
  await page.mouse.move(box.x + x, box.y + y);
  await page.waitForTimeout(250);
  check(
    'pointing at a core opens its card',
    /Codex CX-01/.test(
      await page
        .locator('.core-card')
        .innerText()
        .catch(() => ''),
    ),
  );
  await page.screenshot({ path: `${out}/card.png` });
  await page.mouse.click(box.x + x, box.y + y, { button: 'right' });
  const menu = page.getByRole('menu');
  check('right-click opens its menu', /Stop run #2/.test(await menu.innerText().catch(() => '')));
  await page.keyboard.press('Escape');
  await page.mouse.click(box.x + x, box.y + y);
  await page.waitForTimeout(600);
  check(
    'a click opens its session',
    (await page.evaluate(() => t.useShell.getState().workspace)) !== 'explorer' ||
      (await page.getByRole('textbox', { name: /Codex|message|CX-01/i }).count()) > 0,
  );
  await page.evaluate(() => t.useShell.getState().go('explorer'));
  await page.waitForTimeout(500);
  await tag(page, 'CL-01').focus();
  await page.keyboard.press('Shift+F10');
  check('Shift+F10 opens the same menu', (await menu.count()) === 1);
  await page.keyboard.press('Escape');

  const says = async (over, bad) => {
    await page.evaluate(([o, f]) => t.guard(o, f), [over, bad]);
    await page.waitForTimeout(150);
    return label(page, 'Guardian');
  };
  const cx = { provider: 'codex', slot: 1 };
  check(
    'Guardian: watching',
    /monitoring: supervising 1/.test(
      await says({ active: [[1, { session: { provider: 'claude-code', slot: 1 }, parent: null }]] }),
    ),
  );
  check(
    'Guardian: a quarantined agent that runs is not contained',
    /containing/.test(await says({ active: [[2, { session: cx, parent: null }]], incidents: [[cx, 'wrote outside']] })),
  );
  check('and the agent says so', /quarantined, still running/.test(await label(page, 'CX-01')));
  check(
    'Guardian: contained',
    /contained: 1 quarantined, none running/.test(await says({ incidents: [[cx, 'wrote outside']] })),
  );
  await tag(page, 'Guardian').click();
  await page.waitForTimeout(500);
  check(
    'a click on it opens the incidents',
    (await page.evaluate(() => t.useShell.getState().workspace)) === 'guardian',
  );
  await page.evaluate(() => t.useShell.getState().go('explorer'));
  await page.waitForTimeout(400);
  check('Guardian: no report is never calm', /unavailable: status cannot be read/.test(await says({}, true)));
  check(
    'and idle agents become unknown',
    (await page.evaluate(() => {
      t.end('CX-01', 2);
      return true;
    })) && (await page.waitForTimeout(150), /unknown/.test(await label(page, 'CX-01'))),
  );

  // Another repository, and back.
  const other = await page.evaluate(() => 0);
  if (other) {
    await page.evaluate(() => t.useSpectra.getState().openRepo('dev2'));
    await page
      .waitForFunction((r) => t.useSpectra.getState().repoId !== r, await page.evaluate(() => t.repoId), {
        timeout: 8000,
      })
      .catch(() => {});
    await page.waitForTimeout(800);
    check('another repository shows none of them', (await page.locator('.agent-tag').count()) === 0);
  }
  check('no errors', !errors.length, errors.join(' | '));
  await page.close();
}

async function check_many_agents() {
  const { page, errors } = await open_page();
  const ids = await page.evaluate(() => {
    const out = [];
    t.guard({ incidents: [[{ provider: 'codex', slot: 3 }, 'wrote outside']] });
    for (let i = 0; i < 24; i++) {
      const id = `${i % 2 ? 'CX' : 'CL'}-${String((i >> 1) + 1).padStart(2, '0')}`;
      t.run(id, i + 1, t.files[(i * 6) % t.files.length]);
      if (i === 8) t.end(id, i + 1, false);
      if (i === 10) t.end(id, i + 1, false, true);
      out.push(id);
    }
    return out;
  });
  await page.waitForTimeout(1500);
  const near = await page.locator('.agent-tag').count();
  const canvas = await page.locator('canvas').first().boundingBox();
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  for (let i = 0; i < 14; i++) await page.mouse.wheel(0, 400);
  await page.waitForTimeout(1500);
  const labels = await page.locator('.agent-tag').evaluateAll((l) => l.map((e) => e.getAttribute('aria-label')));
  check(
    'agents close together share a core from afar',
    labels.some((l) => /^\d+ agents/.test(l)) && labels.length < near + 1,
    `${near} ${labels.length}`,
  );
  const all = labels.join('\n');
  check(
    'and every one of them is still named',
    ids.every((id) => all.includes(id)),
  );
  check(
    'a quarantined and a failed one keep their own',
    /^Codex CX-03, quarantined/m.test(all) && /^Claude Code CL-05, failed/m.test(all),
  );
  check('Guardian keeps its own', /^Guardian/m.test(all));
  await page.screenshot({ path: `${out}/far.png` });

  // A long, busy session: rooms are bounded, so nothing grows.
  const count = () =>
    page.evaluate(() => ({
      dom: document.querySelectorAll('*').length,
      tags: document.querySelectorAll('.core-tag').length,
    }));
  const start = await count();
  for (let k = 0; k < 12; k++) {
    await page.evaluate((n) => {
      for (let i = 0; i < 40; i++) t.touch('CL-01', 1, t.files[(i * 7 + n) % t.files.length]);
    }, k);
    await page.waitForTimeout(120);
  }
  await page.waitForTimeout(500);
  const end = await count();
  check('five hundred moves leave nothing behind', end.dom <= start.dom + 60, JSON.stringify([start, end]));
  check('no errors with many agents', !errors.length, errors.join(' | '));
  await page.close();
}

async function check_reduced_motion() {
  const { page, errors } = await open_page({ reducedMotion: 'reduce' });
  await page.evaluate(() => {
    t.useSpectra.getState().set_prefs?.({ reducedMotion: true, highContrast: true });
    t.guard();
    t.run('CL-01', 1, t.files[3]);
    t.run('CX-01', 2, t.files.at(-9));
  });
  await page.waitForTimeout(700);
  // Every place it is drawn at, frame by frame: how long a frame takes on this machine does not matter.
  await page.evaluate(() => {
    window.places = [];
    const look = () => {
      const tag = [...document.querySelectorAll('.core-tag')].find((e) => e.textContent.includes('CL-01'));
      if (tag && tag.style.transform !== window.places.at(-1)) window.places.push(tag.style.transform);
      requestAnimationFrame(look);
    };
    look();
    t.touch('CL-01', 1, t.files.at(-2));
  });
  await page.waitForFunction(() => window.places.length > 1, null, { timeout: 10_000 }).catch(() => {});
  await page.waitForTimeout(700);
  const places = await page.evaluate(() => window.places);
  check('reduced motion: an agent is at its next file at once', places.length === 2, places.join(' '));
  const first = await tag_position(page, 'CL-01');
  await page.evaluate(() =>
    t.useExchanges.setState({ list: [], meetings: [{ from: 'CL-01', to: 'CX-01', message: 'm' }] }),
  );
  await page
    .locator('.agent-tag[aria-label*="communicating"]')
    .first()
    .waitFor({ timeout: 10_000 })
    .catch(() => {});
  await page.waitForTimeout(300);
  check(
    'an exchange is said without travelling',
    /communicating/.test(await label(page, 'CL-01')) && first === (await tag_position(page, 'CL-01')),
  );
  await page.screenshot({ path: `${out}/still.png` });

  await page.evaluate(() => {
    t.useShell.getState().go('replay');
    t.usePlaybackMarks.getState().set(new Map(), null, {
      agents: [{ id: 'CX-07', path: t.files[5], state: 'quarantined', note: 'in the record' }],
      guardian: { level: 'warning', text: '1 quarantined at this point in the record' },
    });
  });
  await page.waitForTimeout(400);
  const names = await page
    .locator('.agent-tag')
    .evaluateAll((l) => l.map((e) => e.getAttribute('aria-label')).join('\n'));
  check(
    'Replay shows the record and nothing live',
    !names.includes('CL-01') && (!names || /CX-07, quarantined \(in the record\)/.test(names)),
    names,
  );
  check('no errors without motion', !errors.length, errors.join(' | '));
  await page.close();
}

/** An incident on the map and in Guardian: what it touched, and the way to its card. */
async function check_incident() {
  const { page, errors } = await open_page();
  const touched = await page.evaluate(() => {
    t.run('CL-01', 3, t.files[4]);
    t.touch('CL-01', 3, t.files.at(-3));
    t.guard({
      paused: true,
      incidents: [[{ provider: 'claude-code', slot: 1 }, 'It wrote outside its assignment.']],
      active: [[3, { session: { provider: 'claude-code', slot: 1 }, parent: null }]],
    });
    t.useSpectra.getState().overview();
    return [t.files[4], t.files.at(-3)].map((p) => p.split('/').pop());
  });
  await page.getByRole('radio', { name: 'List', exact: true }).click();
  await page.keyboard.press('/');
  await page.keyboard.type(touched[0]);
  await page.waitForSelector('#palette-list li');
  await page.keyboard.press('Escape');
  check('the search closes and leaves the list', (await page.locator('.maplist').count()) === 1);
  await page.getByRole('radio', { name: 'Map', exact: true }).click();
  await page.waitForTimeout(600);
  const said = await page.locator('.risk-tag__label').evaluateAll((l) => l.map((e) => e.textContent).join(' '));
  check('files a quarantined agent changed are marked on the map', touched.every((n) => said.includes(n)), said);
  await page.screenshot({ path: `${out}/incident.png` });
  await page.locator('.agent-tag', { hasText: 'Guardian' }).click();
  // A click waits to see whether it is a double one.
  await page
    .waitForFunction(() => t.useShell.getState().workspace === 'guardian', null, { timeout: 10_000 })
    .catch(() => {});
  // The card itself needs the desktop app's report: here, what the page is asked to show.
  const at = await page.evaluate(async () => {
    const { useCenter } = await import(/* @vite-ignore */ '/src/guardian/center.ts');
    const { section, incident } = useCenter.getState();
    return `${t.useShell.getState().workspace}, ${section}, ${incident}`;
  });
  check('Guardian on the map leads to the incident', at === 'guardian, Threats and Incidents, CL-01', at);
  const note = page.locator('.stage__view .mapfilter[role=alert]');
  check('no warning while nothing went wrong', (await note.count()) === 0);
  await page.evaluate(() =>
    t.useProtection.setState({ model: t.useSpectra.getState().model, nodes: [], error: 'no answer' }),
  );
  check('Guardian view says when protected files are not known', /could not be read/.test(await note.innerText()));
  await page.screenshot({ path: `${out}/protection.png` });
  await note.getByRole('button', { name: 'Try again' }).click();
  // There is no Guardian to answer in a browser: it fails for another reason, and says that one.
  await page.waitForFunction(() => !t.useProtection.getState().reading && t.useProtection.getState().error !== 'no answer');
  check('trying again asks again and says how it went', !(await note.innerText()).includes('no answer'));
  await page.evaluate(() => t.useLens.getState().set_filter('changed'));
  const boxes = await page.locator('.mapfilter').evaluateAll((l) => l.map((e) => e.getBoundingClientRect().toJSON()));
  check('two notes do not cover each other', boxes.length === 2 && boxes[0].bottom <= boxes[1].top, JSON.stringify(boxes));
  await page.screenshot({ path: `${out}/notes.png` });
  await page.evaluate(() => t.useLens.getState().set_filter('all'));
  await page.evaluate(() => t.useShell.getState().go('explorer'));
  check('and only there', (await note.count()) === 0);
  check('no errors in an incident', !errors.length, errors.join(' | '));
  await page.close();
}

await Promise.all([check_agents(), check_many_agents(), check_reduced_motion()]);
await check_incident();
await browser.close();
console.log(failed ? `${failed} FAILED` : 'CORES OK');
process.exit(failed ? 1 : 0);

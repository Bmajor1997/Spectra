// Drives the built desktop app through the WebDriver of its web view, so a journey
// uses the real window, the real Rust side and the real file system: WebKit's own
// on Linux and Microsoft's on Windows. macOS offers none for apps.
import { readFileSync } from 'node:fs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const ELEMENT = 'element-6066-11e4-a52e-4f735466cecf';
const KEYS = { Enter: '\uE007', Escape: '\uE00C', Tab: '\uE004', ArrowDown: '\uE015', Home: '\uE011', Control: '\uE009', Alt: '\uE00A', Shift: '\uE008', Backspace: '\uE003' };

/** Repeats a check until it gives a value, and says what was awaited when it never does. */
export async function until(what, check, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  do {
    try {
      const found = await check();
      if (found) return found;
      last = undefined;
    } catch (e) {
      last = e;
    }
    await wait(100);
  } while (Date.now() < end);
  throw new Error(`Never happened: ${what}`, { cause: last });
}

export const WINDOWS = process.platform === 'win32';

const DEBUG_PORT = 9333;
const debugger_answers = () => fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`).then((r) => r.json(), () => null);

/** Windows' web view takes no debugging port from the environment of an app that sets its own arguments, only from a policy of the machine. */
function start_on_windows(binary, args, env) {
  const key = 'HKLM\\SOFTWARE\\Policies\\Microsoft\\Edge\\WebView2\\AdditionalBrowserArguments';
  execFileSync('reg', ['add', key, '/v', path.basename(binary), '/d', `--remote-debugging-port=${DEBUG_PORT}`, '/f'], { stdio: 'ignore' });
  return spawn(path.resolve(binary), args, { env, stdio: 'inherit' });
}

export async function open_app({ binary, args = [], env, port = Number(process.env.SPECTRA_DRIVER_PORT ?? 4455) }) {
  const started = WINDOWS ? start_on_windows(binary, args, env) : null;
  if (started) await until('the web view can be driven', async () => (await debugger_answers())?.length, 60000);
  // The runner has Microsoft's driver and names its folder. It may be one version ahead of the web view.
  const program = WINDOWS ? path.join(process.env.EDGEWEBDRIVER ?? '', 'msedgedriver.exe') : 'WebKitWebDriver';
  const wanted = WINDOWS
    ? { browserName: 'webview2', 'ms:edgeOptions': { debuggerAddress: `127.0.0.1:${DEBUG_PORT}` } }
    : { 'webkitgtk:browserOptions': { binary, args } };
  const driver = spawn(program, [`--port=${port}`, ...(WINDOWS ? ['--disable-build-check'] : [])], { env, stdio: 'inherit' });
  const call = async (method, path, body) => {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, body: body && JSON.stringify(body) });
    const { value } = await response.json();
    if (!response.ok) throw new Error(`${value.error}: ${value.message}`);
    return value;
  };
  /** Closes the window as a person does, and by force only when it stays. */
  const end_app = async () => {
    if (!started) return;
    const gone = () => started.exitCode !== null || started.signalCode !== null;
    if (!gone()) execFileSync('taskkill', ['/PID', String(started.pid)], { stdio: 'ignore' });
    await until('the app ends', gone).catch(() => execFileSync('taskkill', ['/F', '/T', '/PID', String(started.pid)], { stdio: 'ignore' }));
    await until('its web view ends', async () => !(await debugger_answers()));
  };
  // The next app uses the same port and, after a restart, the same files.
  const end_driver = async () => {
    if (driver.exitCode !== null || driver.signalCode !== null) return;
    const ended = once(driver, 'exit');
    driver.kill();
    await ended;
  };
  let at, main;
  try {
    await until('the driver answers', () => call('GET', '/status'));
    const { sessionId } = await call('POST', '/session', {
      capabilities: { alwaysMatch: wanted },
    });
    at = `/session/${sessionId}`;
    main = await call('GET', `${at}/window`);
  } catch (e) {
    await end_driver();
    await end_app();
    throw e;
  }
  const choose = (handle) => call('POST', `${at}/window`, { handle });
  const app = {
    main_window: () => choose(main),
    /** Waits for a second window, such as Guardian's, and works in it from now on. */
    async next_window() {
      const other = await until('a second window opens', async () => (await app.windows()).find((w) => w !== main));
      await choose(other);
      return other;
    },
    /** Runs a function in the page. */
    run: (fn, ...args) => call('POST', `${at}/execute/sync`, { script: `return (${fn}).apply(null, arguments)`, args }),
    windows: () => call('GET', `${at}/window/handles`),
    text: () => app.run(() => document.body.innerText),
    /** The visible control with this role-like selector and accessible name or text. */
    find: (selector, name) =>
      until(`${selector} ${name ?? ''}`, () =>
        app.run(
          (selector, name) =>
            [...document.querySelectorAll(selector)].find((e) => {
              const label = (e.getAttribute('aria-label') ?? e.labels?.[0]?.innerText ?? e.innerText ?? e.title).trim();
              return e.checkVisibility() && !e.closest('[inert]') && !e.disabled && (name === null || label === name || label.startsWith(`${name}\n`));
            }) ?? null,
          selector,
          name ?? null,
        ),
      ),
    // The page may be drawn again between finding a control and using it.
    use: (selector, name, action, body) =>
      until(`${action} on ${selector} ${name ?? ''}`, async () => {
        const element = await app.find(selector, name);
        await app.run((e) => e.scrollIntoView({ block: 'center' }), element);
        // A page corrects its width when it is first drawn. A click before that lands on the control's neighbour.
        await app.run(() => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(() => drawn(true))))));
        await call('POST', `${at}/element/${element[ELEMENT]}/${action}`, body).catch((e) => {
          // The click closed its own window, as an answer to Guardian does.
          if (!e.message.startsWith('no such window')) throw e;
        });
        return true;
      }),
    click: (selector, name) => app.use(selector, name, 'click', {}),
    type: (selector, name, text) => app.use(selector, name, 'value', { text }),
    /** Presses keys as on a keyboard, such as press('Control', 'k'). */
    press: (...keys) => {
      const values = keys.map((key) => KEYS[key] ?? key);
      return call('POST', `${at}/actions`, {
        actions: [{ type: 'key', id: 'keyboard', actions: [...values.map((value) => ({ type: 'keyDown', value })), ...values.toReversed().map((value) => ({ type: 'keyUp', value }))] }],
      });
    },
    write: async (text) => {
      for (const letter of text) await app.press(letter);
    },
    screenshot: async () => Buffer.from(await call('GET', `${at}/screenshot`), 'base64'),
    /** Ends the app as a crash or power loss would, with no chance to save. */
    crash() {
      if (started) return void execFileSync('taskkill', ['/F', '/PID', String(started.pid)]);
      const children = readFileSync(`/proc/${driver.pid}/task/${driver.pid}/children`, 'utf8').split(' ').filter(Boolean);
      if (!children.length) throw new Error('The app is not running');
      for (const pid of children) process.kill(Number(pid), 'SIGKILL');
    },
    async close() {
      await call('DELETE', at).catch(() => {});
      await end_driver();
      await end_app();
    },
  };
  return app;
}

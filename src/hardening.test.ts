import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { harden_prototypes } from './hardening';

/** A fresh JavaScript realm, so hardening never touches the test runner's own prototypes. */
function realm() {
  const ctx = vm.createContext();
  const g = vm.runInContext('globalThis', ctx) as typeof globalThis;
  return { g, run: (code: string) => vm.runInContext(code, ctx) as unknown };
}

describe('prototype hardening (black-screen regression)', () => {
  it('lets objects define their own toString, as Monaco does, after hardening', () => {
    const { g, run } = realm();
    harden_prototypes(g);
    // The exact Monaco pattern (KeyCodeUtils) that threw under Tauri's plain freeze, in strict mode.
    const result = run(
      `'use strict';
       var KeyCodeUtils = {};
       function toString(k) { return 'key' + k; }
       KeyCodeUtils.toString = toString;
       KeyCodeUtils.toString(7);`,
    );
    expect(result).toBe('key7');
  });

  it('documents the failure it replaces: a plain freeze makes that pattern throw', () => {
    const { g, run } = realm();
    g.Object.freeze(g.Object.prototype);
    expect(() => run(`'use strict'; var o = {}; o.toString = function () {};`)).toThrow(/read only|readonly/i);
  });

  it('still blocks prototype pollution and replacement', () => {
    const { g, run } = realm();
    harden_prototypes(g);
    expect(() => run(`'use strict'; Object.prototype.polluted = 1;`)).toThrow();
    expect(() => run(`'use strict'; Object.prototype.toString = function () { return 'x'; };`)).toThrow();
    expect(() => run(`'use strict'; ({}).__proto__.isAdmin = true;`)).toThrow();
    // Non-strict code: adding a key silently fails; replacing a hardened method throws.
    run(`Object.prototype.sloppy = 1;`);
    expect(() => run(`Object.prototype.valueOf = null;`)).toThrow();
    expect(run(`({}).polluted === undefined && ({}).isAdmin === undefined && ({}).sloppy === undefined && typeof ({}).valueOf === 'function' && String({}) === '[object Object]'`)).toBe(true);
    expect(g.Object.isFrozen(g.Object.prototype)).toBe(true);
  });

  it('keeps inherited methods working and is idempotent', () => {
    const { g, run } = realm();
    expect(harden_prototypes(g)).toBe(true);
    expect(harden_prototypes(g)).toBe(false);
    expect(run(`({a:1}).hasOwnProperty('a') && Object.prototype.toString.call([]) === '[object Array]'`)).toBe(true);
  });

  it('the desktop shell relies on this hardening instead of the plain freeze', () => {
    const conf = JSON.parse(readFileSync('src-tauri/tauri.conf.json', 'utf8'));
    expect(conf.app.security.freezePrototype).toBe(false);
    expect(readFileSync('src/main.tsx', 'utf8').split('\n')[0]).toBe("import './harden';");
  });
});

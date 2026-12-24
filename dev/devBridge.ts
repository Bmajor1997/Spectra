/**
 * Browser development bridge (Vite dev server only — `apply: 'serve'`).
 *
 * Lets the UI run in a normal browser against REAL repositories by invoking
 * the same Rust core (`spectra-index`) the desktop shell uses, so boundary
 * checks are identical. Only repositories listed in SPECTRA_DEV_REPOS
 * (path-delimited) are exposed, and the server binds to localhost.
 * Nothing here is included in production builds.
 */
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { execFile } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';

function indexer_path(root: string): string {
  const exe = process.platform === 'win32' ? 'spectra-index.exe' : 'spectra-index';
  for (const profile of ['release', 'debug']) {
    const p = path.join(root, 'src-tauri', 'target', profile, exe);
    if (fs.existsSync(p)) return p;
  }
  throw new Error('spectra-index not built: run `cargo build --release --manifest-path src-tauri/Cargo.toml -p spectra-core --bin spectra-index`');
}

function run_indexer(bin: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (err, stdout, stderr) => {
      if (err) reject(new Error(stderr.trim() || err.message));
      else resolve(stdout);
    });
  });
}

export function spectra_dev_bridge(): Plugin {
  const projectRoot = process.cwd();
  const repos = (process.env.SPECTRA_DEV_REPOS ?? projectRoot)
    .split(path.delimiter)
    .filter(Boolean)
    .map((p) => path.resolve(p));
  return {
    name: 'spectra-dev-bridge',
    apply: 'serve',
    configureServer(server) {
      const answer = async (req: IncomingMessage, res: ServerResponse) => {
        const send = (status: number, body: string) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.setHeader('cache-control', 'no-store');
          res.end(body);
        };
        try {
          // Inside the try: a malformed address is a 400, not an unhandled rejection.
          const url = new URL(req.url ?? '/', 'http://localhost');
          if (url.pathname === '/repos') {
            return send(200, JSON.stringify(repos.map((r, i) => ({ id: `dev${i}`, name: path.basename(r), path: r }))));
          }
          const idx = Number((url.searchParams.get('repo') ?? '').replace(/^dev/, ''));
          const root = repos[idx];
          if (!Number.isInteger(idx) || !root) return send(404, JSON.stringify({ error: 'unknown repository' }));
          const bin = indexer_path(projectRoot);
          if (url.pathname === '/scene') return send(200, await run_indexer(bin, ['scene', root]));
          if (url.pathname === '/read') {
            const rel = url.searchParams.get('path') ?? '';
            return send(200, await run_indexer(bin, ['read', root, rel]));
          }
          send(404, JSON.stringify({ error: 'not found' }));
        } catch (e) {
          send(400, JSON.stringify({ error: (e as Error).message }));
        }
      };
      server.middlewares.use('/__spectra', (req, res) => void answer(req, res));
    },
  };
}

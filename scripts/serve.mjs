/**
 * Tiny static server for local/preview work. No dependencies.
 *
 * `python3 -m http.server` was the old dev server and it sends no Cache-Control
 * at all, so browsers happily reuse app.js from a heuristic cache while the
 * page markup comes fresh. That is the same "new HTML + old script" trap the
 * service worker used to set. Everything here is served no-store, so what you
 * reload is what is on disk.
 *
 * Production is unaffected: this file is not deployed and not precached.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve } from 'node:path';

const ROOT = resolve(process.argv[2] ?? '.');
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

async function resolveFile(urlPath) {
  const clean = normalize(decodeURIComponent(urlPath.split('?')[0])).replace(/^(\.\.[/\\])+/, '');
  const target = join(ROOT, clean);
  if (!target.startsWith(ROOT)) return null;

  try {
    const info = await stat(target);
    if (info.isDirectory()) {
      const index = join(target, 'index.html');
      await stat(index);
      return index;
    }
    return target;
  } catch {
    // Old links such as /arpittypes.html fall back to the app shell.
    if (!extname(target)) {
      try {
        await stat(join(ROOT, 'index.html'));
        return join(ROOT, 'index.html');
      } catch {
        return null;
      }
    }
    return null;
  }
}

const server = createServer(async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end('Method Not Allowed');
    return;
  }

  const file = await resolveFile(req.url ?? '/');
  if (!file) {
    res.writeHead(404, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Not found');
    return;
  }

  try {
    const body = await readFile(file);
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Content-Length': body.length,
      // never let a preview go stale
      'Cache-Control': 'no-store, must-revalidate',
      Pragma: 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(body);
  } catch {
    res.writeHead(500, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Read error');
  }
});

server.on('request', (req, res) => {
  // request log: the fastest way to tell whether a browser is really hitting
  // the server or serving itself from cache
  res.on('finish', () => {
    console.log(`${new Date().toISOString()} ${res.statusCode} ${req.method} ${req.url}`);
  });
});

server.listen(PORT, HOST, () => {
  console.log(`AruTypes on http://${HOST}:${PORT} (root ${ROOT}, no-store)`);
});

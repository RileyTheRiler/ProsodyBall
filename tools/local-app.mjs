// Development and test server. Serve the same files as the offline app.
// A local checkout can also contain research recordings or bridge credentials.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';

const root = new URL('../', import.meta.url);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.woff2': 'font/woff2', '.png': 'image/png',
  '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json',
};
const headers = { 'Cache-Control': 'no-cache' };
for (const line of readFileSync(new URL('_headers', root), 'utf8').split('\n')) {
  const match = line.match(/^\s+([\w-]+):\s*(.+)$/);
  if (match) headers[match[1]] = match[2].trim();
}
const worker = readFileSync(new URL('service-worker.js', root), 'utf8');
const shell = worker.match(/const APP_SHELL = \[([\s\S]+?)\];/)?.[1];
if (!shell) throw new Error('Offline asset list unavailable');
const files = new Map([['/', 'index.html'], ['/service-worker.js', 'service-worker.js']]);
for (const [, name] of shell.matchAll(/'\.\/([\w./-]+)'/g)) {
  if (!types[extname(name)] || name.split('/').some(part => !part || part.startsWith('.'))) {
    throw new Error('Unexpected offline asset ' + name);
  }
  files.set('/' + name, name);
}

export async function startLocalApp(port = 0) {
  const server = createServer(async (req, res) => {
    const unavailable = code => { res.writeHead(code, headers); res.end(); };
    if (req.method !== 'GET' && req.method !== 'HEAD') return unavailable(405);
    const name = files.get(req.url.split('?')[0]);
    if (!name) return unavailable(404);
    const file = fileURLToPath(new URL(name, root));
    try {
      if (await realpath(file) !== file) return unavailable(404);
      const bytes = await readFile(file);
      res.writeHead(200, { ...headers, 'Content-Type': types[extname(name)], 'Content-Length': bytes.length });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch {
      unavailable(404);
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const server = await startLocalApp(Number(process.env.PORT || 3000));
  console.log('Vox Ball running at http://127.0.0.1:' + server.address().port);
}

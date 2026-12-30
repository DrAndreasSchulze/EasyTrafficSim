#!/usr/bin/env node
// Kleiner lokaler Webserver für die Kartenansicht.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = normalize(join(fileURLToPath(import.meta.url), '..', '..'));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.json': 'application/json', '.css': 'text/css' };
const port = Number(process.env.PORT ?? 8080);
createServer(async (req, res) => {
  try {
    let path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (path === '/') { res.writeHead(302, { Location: '/viewer/' }); return res.end(); }
    if (path.endsWith('/')) path += 'index.html';
    const file = normalize(join(root, path));
    if (!file.startsWith(root)) throw new Error('outside');
    if (path.split('/').some((p) => p.startsWith('.')) || !types[extname(file)]) throw new Error('hidden');
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': `${types[extname(file)]}; charset=utf-8` });
    res.end(body);
  } catch { res.writeHead(404); res.end('Nicht gefunden'); }
}).listen(port, '127.0.0.1', () => console.log(`Kartenansicht: http://localhost:${port}/viewer/`));

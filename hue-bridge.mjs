#!/usr/bin/env node
// hue-bridge.mjs — local helper that lets ProsodyBall drive real Philips Hue bulbs.
//
// Why this exists:
//   A browser can't talk to a Hue Bridge directly. Current Hue firmware exposes
//   the local API over HTTPS only, with a self-signed certificate browsers reject,
//   and the bridge's CORS behavior is unreliable — plus an HTTPS-hosted page can't
//   reach a plain-HTTP LAN address (mixed content). Node has none of those limits.
//
// What it does (zero npm dependencies — Node built-ins only):
//   1. Discovers + pairs your bridge (you press the round link button once).
//   2. Serves ProsodyBall over http://localhost so there's no mixed-content/CORS pain.
//   3. Accepts POST /hue/light {on,h,s,l} from the app's "Custom HTTP endpoint"
//      bulb transport and forwards it to the bridge as a color command.
//
// Usage:
//   node hue-bridge.mjs            # first run walks you through pairing
//   # then open the printed http://localhost URL, go Settings → Smart Bulb,
//   # choose "Custom HTTP endpoint", set the URL it prints, and enable.
//
// Optional env vars:
//   HUE_BRIDGE_IP=192.168.1.20     # skip discovery (use if auto-discovery fails)
//   HUE_GROUP=0                    # which Hue group to drive (0 = all lights, default)
//   PORT=4793                      # local server port

import os from 'node:os';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hslToHueApi } from './bulb-controller.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 4793;
const GROUP = process.env.HUE_GROUP ?? '0';
const CREDS_FILE = path.join(os.homedir(), '.voxball-hue-credentials.json');
const LEGACY_FILE = path.join(__dirname, '.hue-credentials.json');
const DEVICE_TYPE = 'prosodyball#helper';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const MIME = {
  '.webmanifest': 'application/manifest+json', '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.css': 'text/css', '.json': 'application/json', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.woff': 'font/woff', '.woff2': 'font/woff2', '.wav': 'audio/wav', '.mp3': 'audio/mpeg',
};

// --- Bridge HTTP (HTTPS, self-signed cert accepted on the trusted LAN) ---------
function bridgeRequest(ip, method, apiPath, body) {
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request({
      host: ip,
      port: 443,
      method,
      path: apiPath,
      rejectUnauthorized: false, // local LAN device with a self-signed cert
      headers: data
        ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }
        : {},
      timeout: 5000,
    }, (res) => {
      let buf = '';
      res.on('data', (c) => { buf += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(buf || 'null')); } catch { resolve(buf); }
      });
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('bridge request timed out')));
    if (data) req.write(data);
    req.end();
  });
}

async function discoverBridgeIp() {
  if (process.env.HUE_BRIDGE_IP) return process.env.HUE_BRIDGE_IP;
  try {
    const res = await fetch('https://discovery.meethue.com').then((r) => r.json());
    if (Array.isArray(res) && res[0]?.internalipaddress) return res[0].internalipaddress;
  } catch { /* fall through */ }
  return null;
}

async function pairWithBridge(ip) {
  console.log('\n👉  Press the round link button on top of your Hue Bridge now…');
  for (let attempt = 0; attempt < 60; attempt++) {
    const res = await bridgeRequest(ip, 'POST', '/api', { devicetype: DEVICE_TYPE });
    const entry = Array.isArray(res) ? res[0] : null;
    if (entry?.success?.username) return entry.success.username;
    if (entry?.error?.type === 101) { // "link button not pressed"
      process.stdout.write('.');
      await sleep(2000);
      continue;
    }
    throw new Error('Pairing failed: ' + JSON.stringify(res));
  }
  throw new Error('Timed out waiting for the link button (60s).');
}

function loadCreds() {
  try { return JSON.parse(fs.readFileSync(CREDS_FILE, 'utf8')); } catch { return null; }
}
function saveCreds(creds) {
  const temporary = CREDS_FILE + '.' + process.pid;
  fs.writeFileSync(temporary, JSON.stringify(creds), { flag: 'wx', mode: 0o600 });
  fs.renameSync(temporary, CREDS_FILE);
}

async function ensureConnection() {
  // Preserve earlier pairings without leaving a secret in the project folder.
  if (fs.existsSync(LEGACY_FILE)) {
    if (fs.existsSync(CREDS_FILE) || !fs.lstatSync(LEGACY_FILE).isFile()) {
      throw new Error('Move the old .hue-credentials.json out of the app folder before starting.');
    }
    fs.chmodSync(LEGACY_FILE, 0o600);
    fs.renameSync(LEGACY_FILE, CREDS_FILE);
  }
  let creds = loadCreds();
  if (creds?.ip && creds?.username) {
    // Verify the stored credentials still work.
    const lights = await bridgeRequest(creds.ip, 'GET', `/api/${encodeURIComponent(creds.username)}/lights`).catch(() => null);
    if (lights && !lights.error && !Array.isArray(lights)) return { ...creds, lights };
    console.log('Stored Hue credentials no longer valid — re-pairing.');
  }
  const ip = await discoverBridgeIp();
  if (!ip) {
    throw new Error('Could not find a Hue Bridge. Set HUE_BRIDGE_IP=<bridge-ip> and retry.');
  }
  console.log(`Found Hue Bridge at ${ip}.`);
  const username = await pairWithBridge(ip);
  creds = { ip, username };
  saveCreds(creds);
  console.log('\n✅  Paired! Credentials saved in your home directory');
  const lights = await bridgeRequest(ip, 'GET', `/api/${encodeURIComponent(username)}/lights`).catch(() => ({}));
  return { ...creds, lights };
}

// --- Forward a color command to the bridge ------------------------------------
async function setColor(creds, { on = true, h = 0, s = 0, l = 50 }) {
  const { hue, sat, bri } = hslToHueApi(h, s, l);
  const action = on ? { on: true, hue, sat, bri, transitiontime: 1 } : { on: false };
  return bridgeRequest(creds.ip, 'PUT', `/api/${encodeURIComponent(creds.username)}/groups/${encodeURIComponent(GROUP)}/action`, action);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 16384) {
      req.resume();
      throw new RangeError('Body too large');
    }
    chunks.push(chunk);
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (!body || typeof body.on !== 'boolean' ||
      (body.on && ![body.h, body.s, body.l].every(Number.isFinite))) throw new TypeError('Invalid color');
  return body;
}

function serveStatic(route, res) {
  let name;
  try { name = route === '/' ? 'index.html' : decodeURIComponent(route.slice(1)); }
  catch { res.writeHead(400).end(); return; }
  // Serve only web assets. Never expose the checkout, caches, settings, or uploads.
  if (!/^((index|phone)\.html|manifest\.webmanifest|dsp-constants\.generated\.js|[a-z0-9-]+\.(js|css)|vendor\/(peerjs\.min|qrcode-generator)\.js|icons\/[\w-]+\.(png|svg)|fonts\/[\w-]+\.woff2)$/.test(name)) {
    res.writeHead(403).end();
    return;
  }
  const file = path.join(__dirname, name);
  fs.realpath(file, (err, actual) => {
    if (err || actual !== file || path.relative(__dirname, actual) !== path.normalize(name)) {
      res.writeHead(404).end();
      return;
    }
    fs.readFile(actual, (error, data) => {
      if (error) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(actual)] });
      res.end(data);
    });
  });
}

export function createHueServer(creds, send = setColor) {
  const server = http.createServer(async (req, res) => {
    const port = server.address().port;
    const hosts = ['localhost:' + port, '127.0.0.1:' + port];
    const origin = req.headers.origin;
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "script-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'");
    if (!hosts.includes(req.headers.host) || (origin !== undefined && !hosts.some(host => origin === 'http://' + host))) {
      res.writeHead(403).end();
      return;
    }
    const route = req.url.split('?')[0];
    if (route !== '/hue/light' && route !== '/hue/status') {
      if (req.method !== 'GET' && req.method !== 'HEAD') res.writeHead(405).end();
      else serveStatic(route, res);
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
    }
    if (req.method === 'OPTIONS') {
      res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type' }).end();
      return;
    }
    res.setHeader('Content-Type', 'application/json');
    if (route === '/hue/status' && req.method === 'GET') {
      res.end('{"ok":true}');
      return;
    }
    if (route !== '/hue/light' || req.method !== 'POST') { res.writeHead(405).end(); return; }
    if (!origin || !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) {
      res.writeHead(origin ? 415 : 403).end();
      return;
    }
    let body;
    try { body = await readJsonBody(req); }
    catch (error) {
      res.writeHead(error instanceof RangeError ? 413 : 400, { Connection: 'close' }).end('{"ok":false}');
      return;
    }
    try {
      const result = await send(creds, body);
      if (!Array.isArray(result) || !result.length || result.some(r => !r?.success)) throw new Error();
      res.end('{"ok":true}');
    } catch {
      res.writeHead(502).end('{"ok":false}');
    }
  });
  server.requestTimeout = 15000;
  return server;
}

async function main() {
  const creds = await ensureConnection();
  const server = createHueServer(creds);
  server.listen(PORT, '127.0.0.1', () => {
    const endpoint = `http://localhost:${PORT}/hue/light`;
    console.log(`\n🎈  ProsodyBall + Hue helper running.`);
    console.log(`    Open:            http://localhost:${PORT}`);
    console.log(`    In Settings → Smart Bulb, choose "Custom HTTP endpoint" and set the URL to:`);
    console.log(`                     ${endpoint}`);
    console.log(`    Then flip the enable toggle and start speaking.\n`);
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main().catch((err) => {
  console.error('\n❌ ' + (err && err.message ? err.message : err));
  process.exit(1);
});

// Spawns the real server (not a mock) against an isolated, throwaway
// DATA_DIR so the automated suite never touches server/data/db.json —
// every test run starts from a clean seed+migrate exactly like a fresh
// install would.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = fileURLToPath(new URL('..', import.meta.url));
export const PORT = Number(process.env.TEST_PORT) || 4577;
export const BASE = `http://localhost:${PORT}/api`;

let proc, dataDir;

async function waitForHealth(retries = 40) {
  for (let i = 0; i < retries; i++) {
    try { const r = await fetch(`${BASE}/health`); if (r.ok) return; } catch {}
    await new Promise(res => setTimeout(res, 250));
  }
  throw new Error('server did not become healthy in time');
}

export async function startServer() {
  dataDir = mkdtempSync(path.join(tmpdir(), 'study-agent-test-'));
  proc = spawn(process.execPath, ['src/index.js'], {
    cwd: SERVER_DIR,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, GEMINI_API_KEY: '' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let stderr = '';
  proc.stderr.on('data', d => { stderr += d.toString(); });
  try {
    await waitForHealth();
  } catch (e) {
    throw new Error(`${e.message}\nserver stderr:\n${stderr}`);
  }
}

export async function stopServer() {
  if (proc) { proc.kill(); await new Promise(r => setTimeout(r, 200)); }
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
}

export async function post(pathname, body) {
  const r = await fetch(BASE + pathname, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
export async function patch(pathname, body) {
  const r = await fetch(BASE + pathname, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
export async function get(pathname) {
  const r = await fetch(BASE + pathname);
  return { status: r.status, body: await r.json().catch(() => ({})) };
}

export async function waitUntil(fn, { timeout = 5000, interval = 150 } = {}) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeout) {
    last = await fn();
    if (last) return last;
    await new Promise(r => setTimeout(r, interval));
  }
  throw new Error('waitUntil timed out');
}

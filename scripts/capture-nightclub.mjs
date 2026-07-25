// Capture Club Featherstone as the game actually renders it.
//
//   node scripts/capture-nightclub.mjs [--out DIR] [--keep-reveal] [--port N]
//
// The themed night is derived from the wall clock (clubTheme() has no override hook), so
// the capture shows whichever theme is live now — that decides the lighting overlay and
// the stage display. To shoot a specific theme you would need a dev-only theme override,
// which does not exist and is not worth adding to the render path for a screenshot.
//
// Why this exists: the nightclub is composited from a 51-file art pack, and the only
// honest way to check a placement change is to look at the real composite. The e2e suite
// can do it, but a cold `playwright test` run costs ~4.5 min on this repo; this takes ~40s
// against a purpose-started dev server.
//
// It deliberately starts its OWN Vite server and tears it down. On a OneDrive-synced
// checkout, Vite 5's `publicFiles` set (built at startup, maintained by a watcher) loses
// entries when OneDrive's sync churn fires spurious unlink events — after which EVERY
// public asset silently returns the index.html fallback and the club renders its
// procedural fallback instead of the art. A long-lived dev server drifts into that state,
// so we always use a fresh one, and assertPublicAssetsServed() fails loudly if it happens
// anyway rather than saving a screenshot of the wrong scene.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const OUT_DIR = resolve(arg('out', join(root, 'e2e', 'screens')));
const KEEP_REVEAL = argv.includes('--keep-reveal');
const PORT = Number(arg('port', 5183));

// A public asset whose on-disk size we can compare against what the server returns.
const CANARY = 'assets/nightclub/architecture.png';

async function assertPublicAssetsServed(base) {
  const expected = statSync(join(root, 'public', CANARY)).size;
  const res = await fetch(`${base}/${CANARY}`);
  const got = (await res.arrayBuffer()).byteLength;
  if (got !== expected) {
    throw new Error(
      `Vite is not serving public/ correctly: ${CANARY} returned ${got} bytes, expected ${expected}.\n` +
      `That size is almost certainly the index.html fallback. Restart the dev server; if it\n` +
      `persists, this checkout is inside a synced folder (OneDrive) and Vite's publicFiles\n` +
      `set is being invalidated by sync events — move the repo outside the synced folder.`);
  }
}

const waitFor = async (fn, ms, label) => {
  const t0 = Date.now();
  for (;;) {
    try { if (await fn()) return; } catch (e) { /* not up yet */ }
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${label}`);
    await new Promise(r => setTimeout(r, 500));
  }
};

mkdirSync(OUT_DIR, { recursive: true });
const server = spawn(process.execPath,
  [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--port', String(PORT), '--strictPort'],
  { cwd: root, stdio: 'ignore' });
let browser;
try {
  const base = `http://localhost:${PORT}`;
  await waitFor(async () => (await fetch(base)).ok, 300_000, 'vite dev server');
  await assertPublicAssetsServed(base);

  browser = await chromium.launch();
  const page = await (await browser.newContext({
    viewport: { width: 1280, height: 800 }, serviceWorkers: 'block',
  })).newPage();
  page.on('console', m => { if (m.text().includes('[assets]')) console.warn(m.text()); });

  await page.goto(`${base}/?pres=off`, { waitUntil: 'commit', timeout: 120_000 });
  await page.evaluate(() => { try { localStorage.removeItem('buyrworld_game_save_v1'); } catch (e) {} });
  await page.reload({ waitUntil: 'commit', timeout: 120_000 });
  await page.locator('#title').waitFor({ timeout: 120_000 });
  await page.locator('#btn-quick').click();
  await page.waitForFunction(() => !!window.__gate, null, { timeout: 60_000 });
  // The first-run "How to Play" card (#play-hint-overlay) is appended a moment AFTER the
  // world starts, so it has to be waited for — polling once always misses it, and it
  // would otherwise cover the whole screenshot.
  await page.locator('#ph-go').click({ timeout: 30_000 }).catch(() => {});
  await page.locator('#play-hint-overlay').waitFor({ state: 'detached', timeout: 15_000 }).catch(() => {});

  await page.evaluate(() => window.__gate.uiEnterBuilding('nightclub'));
  await page.locator('#interior').waitFor({ timeout: 60_000 });

  // Every frame of the pack decoded — otherwise we'd screenshot a half-dressed scene.
  let last = null;
  try {
    await waitFor(async () => {
      last = await page.evaluate(() => window.__gate.ncAssets());
      return last.v1Active && last.pending.length === 0 && last.failed.length === 0;
    }, 120_000, 'nightclub art pack');
  } catch (e) {
    console.error(`art pack never settled: ${JSON.stringify(last)}`);
    throw e;
  }

  if (!KEEP_REVEAL) {
    await page.locator('#interior').click({ position: { x: 10, y: 10 } }).catch(() => {});
    await page.waitForTimeout(2000);
  }

  const out = join(OUT_DIR, 'nightclub.png');
  await page.locator('#interior').screenshot({ path: out });
  console.log(`captured → ${out}`);
} finally {
  if (browser) await browser.close();
  server.kill();
}

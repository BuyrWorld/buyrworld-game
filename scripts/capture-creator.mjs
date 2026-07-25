// Capture the character creator as the game actually renders it.
//
//   node scripts/capture-creator.mjs [--out DIR] [--port N]
//
// Starts its own Vite dev server (see the note in capture-nightclub.mjs about Vite's
// publicFiles set drifting on a OneDrive-synced checkout), walks a fresh save to the title
// creator, and shoots every category plus each supported layout.
import { chromium } from '@playwright/test';
import { spawn } from 'node:child_process';
import { statSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const arg = (name, def) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : def; };
const OUT_DIR = resolve(arg('out', join(root, 'e2e', 'screens', 'creator')));
const PORT = Number(arg('port', 5184));
const CANARY = 'assets/character-creator/bodies/body_average_a.png';

async function assertPublicAssetsServed(base) {
  const expected = statSync(join(root, 'public', CANARY)).size;
  const got = (await (await fetch(`${base}/${CANARY}`)).arrayBuffer()).byteLength;
  if (got !== expected) throw new Error(
    `Vite is not serving public/: ${CANARY} returned ${got} bytes, expected ${expected}. ` +
    `That is the index.html fallback — restart the dev server (see docs/character-creator.md).`);
}
const waitFor = async (fn, ms, label) => {
  const t0 = Date.now();
  for (;;) {
    try { if (await fn()) return; } catch (e) {}
    if (Date.now() - t0 > ms) throw new Error(`timed out waiting for ${label}`);
    await new Promise(r => setTimeout(r, 400));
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
  // Vite's very first serve on this repo is extremely slow to cold-start (minutes on the
  // OneDrive-synced filesystem); every subsequent load is fast. Warm it once here so the
  // per-viewport captures below all hit a warm server.
  {
    const warm = await browser.newPage();
    const t0 = Date.now();
    await warm.goto(`${base}/?pres=off`, { waitUntil: 'domcontentloaded', timeout: 600_000 });
    await warm.waitForFunction(() => !!window.__gate, null, { timeout: 600_000 }).catch(() => {});
    console.log(`dev server warmed in ${Date.now() - t0}ms`);
    await warm.close();
  }

  const shoot = async (page, name) => {
    await page.waitForTimeout(450);          // let the composite land + the panel animate in
    await page.locator('#title .box').screenshot({ path: join(OUT_DIR, `${name}.png`) });
    console.log(`  → ${name}.png`);
  };
  const openCreator = async (viewport) => {
    const context = await browser.newContext({ viewport, serviceWorkers: 'block', deviceScaleFactor: 1 });
    const page = await context.newPage();
    page.on('console', m => { if (m.type() === 'error') console.warn('   [page-err]', m.text()); });
    page.on('pageerror', e => console.warn('   [pageerror]', e.message));
    await page.goto(`${base}/?pres=off`, { waitUntil: 'commit', timeout: 300_000 });
    await page.evaluate(() => { try { localStorage.removeItem('buyrworld_game_save_v1'); } catch (e) {} });
    await page.reload({ waitUntil: 'commit', timeout: 300_000 });
    await page.locator('#title').waitFor({ timeout: 300_000 });
    await page.locator('#cc-tabs .cc-tab').first().waitFor({ timeout: 30_000 });
    // Wait for the layered art to actually decode, not just for the DOM.
    await page.locator('#cc-loading').waitFor({ state: 'hidden', timeout: 60_000 }).catch(() => {});
    return page;
  };
  const tab = async (page, label) => {
    await page.locator(`#cc-tabs .cc-tab:text-is("${label}")`).click();
    await page.waitForTimeout(250);
  };

  // ---- 1920×1080: the full walkthrough ----
  console.log('1920x1080 walkthrough');
  let page = await openCreator({ width: 1920, height: 1080 });
  await page.locator('#name-input').fill('Frostine');
  await shoot(page, '01-default');
  await tab(page, 'Body');       await page.locator('.cc-opt').nth(3).click(); await shoot(page, '02-body');
  await tab(page, 'Hair');       await page.locator('.cc-opt').nth(5).click(); await shoot(page, '03-hair');
  await tab(page, 'Tops');       await page.locator('.cc-opt').nth(4).click(); await shoot(page, '04-clothing');
  await tab(page, 'Colours');    await page.locator('[data-cc-colour="topColor"]').nth(7).click(); await shoot(page, '05-colours');
  await tab(page, 'Presets');    await shoot(page, '06-presets');
  await page.locator('[data-cc-preset]').nth(2).click(); await shoot(page, '06b-preset-applied');
  await page.locator('[data-wiz-random]').click(); await shoot(page, '07-randomised');
  // The confirmation state: name filled, Start Life ready.
  await tab(page, 'Body');       await shoot(page, '08-confirm');
  // Compatibility: pick a voluminous hairstyle (page 2 of the paged grid), then show that
  // the Headwear tab has filtered out every hat that cannot sit on it.
  // Clear any randomised hat first: with a close-fitting hat on, the tall hairstyles are
  // (correctly) not offered at all — that is the compatibility rule doing its job.
  await tab(page, 'Headwear'); await page.locator('.cc-opt[aria-label="None"]').click();
  await tab(page, 'Hair');
  await page.locator('#wiz-dots [data-cc-page="1"]').click();
  await page.waitForTimeout(200);
  await page.locator('.cc-opt[aria-label="Afro"]').click();
  await page.waitForTimeout(250);
  await shoot(page, '09a-tall-hair');
  await tab(page, 'Headwear');   await shoot(page, '09-compat-filtered');
  await shoot(page, '11-1920x1080');
  const overflow1080 = await page.evaluate(() => ({
    scrollH: document.documentElement.scrollHeight, clientH: document.documentElement.clientHeight,
    boxBottom: Math.round(document.querySelector('#title .box').getBoundingClientRect().bottom),
  }));
  console.log(`   1920x1080 overflow: ${JSON.stringify(overflow1080)}`,
    overflow1080.scrollH > overflow1080.clientH ? '*** VERTICAL SCROLL ***' : 'no vertical scroll');
  // …then into the game, to prove the world character still renders.
  await page.locator('#btn-start').click();
  await page.locator('#hud-coins').waitFor({ timeout: 30_000 });
  await page.locator('#ph-go').click({ timeout: 30_000 }).catch(() => {});
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(OUT_DIR, '09-in-game.png') });
  console.log('  → 09-in-game.png');
  await page.close();

  // ---- other layouts ----
  for (const [name, viewport] of [
    ['10-1280x720', { width: 1280, height: 720 }],
    ['12-ultrawide', { width: 2560, height: 1080 }],
  ]) {
    console.log(name);
    page = await openCreator(viewport);
    await page.locator('#name-input').fill('Frostine');
    await shoot(page, name);
    // A page scrollbar here would mean the creator does not fit — record it.
    const overflow = await page.evaluate(() => ({
      scrollH: document.documentElement.scrollHeight, clientH: document.documentElement.clientHeight,
      scrollW: document.documentElement.scrollWidth, clientW: document.documentElement.clientWidth,
    }));
    console.log(`   overflow check: ${JSON.stringify(overflow)}`,
      overflow.scrollH > overflow.clientH ? '*** VERTICAL SCROLL ***' : 'no vertical scroll');
    await page.close();
  }

  // ---- couch mode at 1080p ----
  console.log('13-couch');
  page = await openCreator({ width: 1920, height: 1080 });
  await page.evaluate(() => { window.__ccCouch = true; });
  await page.evaluate(() => {
    // Couch mode is a body class applied from settings; set it the way the game does.
    document.body.classList.add('couch-mode');
  });
  await page.locator('#name-input').fill('Frostine');
  await shoot(page, '13-couch-mode');
  await page.close();

  console.log(`\nall shots → ${OUT_DIR}`);
} finally {
  if (browser) await browser.close();
  server.kill();
}

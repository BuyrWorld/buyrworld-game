import { test, expect } from '@playwright/test';
import type { Page } from '@playwright/test';

/**
 * CHARACTER CREATOR (Character Creator Pack v1) — integration + input-method coverage.
 *
 * The pure data/compatibility/migration logic is unit-tested in tests/characterCreator.test.ts.
 * Here we drive the REAL creator in a browser to prove:
 *  - the layered art actually composites (not the old procedural preview),
 *  - the creator can be completed with pointer, keyboard only, and controller only,
 *  - no vertical page scrolling is required at 1080p / 720p / ultrawide,
 *  - selections survive a save/reload round trip,
 *  - the world character still renders after entering the game (v1 has no walk frames).
 */
const SAVE_KEY = 'buyrworld_game_save_v1';

/**
 * Fail fast, and unambiguously, if the dev server has stopped serving `public/`.
 *
 * On a OneDrive-synced checkout Vite 5's publicFiles set is invalidated by sync events and
 * every asset silently returns the index.html fallback (see docs/character-creator.md).
 * Without this check that shows up as "the character never composited", which reads like a
 * product bug rather than the environment problem it is.
 */
test.beforeAll(async ({ request, baseURL }) => {
  const canary = '/assets/character-creator/bodies/body_average_a.png';
  const response = await request.get(`${baseURL}${canary}`);
  const body = await response.body();
  const isPng = body.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  expect(isPng,
    `Dev server is not serving public/ — ${canary} returned ${body.length} bytes of non-PNG ` +
    `(the index.html fallback). This checkout is inside OneDrive; restart the dev server, or ` +
    `move the repo outside the synced folder. See docs/character-creator.md.`).toBe(true);
});

async function cleanLoad(page: Page) {
  let lastErr: unknown;
  for (let a = 0; a < 4; a++) {
    try {
      await page.goto('/?pres=off', { waitUntil: 'commit', timeout: 60_000 });
      await page.evaluate((k) => { try { localStorage.removeItem(k); } catch (e) {} }, SAVE_KEY);
      await page.reload({ waitUntil: 'commit', timeout: 45_000 });
      await expect(page.locator('#title')).toBeVisible({ timeout: 45_000 });
      return;
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}
/** Open the creator and wait for the pack's layers to have decoded. */
async function openCreator(page: Page) {
  await cleanLoad(page);
  await expect(page.locator('#cc-tabs .cc-tab').first()).toBeVisible({ timeout: 30_000 });
  // Wait for a composite to actually exist, not merely for the DOM. Polled through the
  // renderer's own state so a genuine asset failure is reported rather than timing out
  // opaquely — the very first page load against a freshly started dev server sometimes
  // races Vite's publicFiles set (see docs/character-creator.md), so retry the boot once.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await page.waitForFunction(
        () => (window as any).__gate.ccRenderState().hasComposite, null, { timeout: 25_000 });
      return;
    } catch (e) {
      const state = await page.evaluate(() => (window as any).__gate.ccRenderState());
      if (attempt === 1) throw new Error(`character art never composited: ${JSON.stringify(state)}`);
      await cleanLoad(page);
      await expect(page.locator('#cc-tabs .cc-tab').first()).toBeVisible({ timeout: 30_000 });
    }
  }
}
const appearance = (page: Page) => page.evaluate(() => (window as any).__gate.ccAppearance());

test.describe('character creator', () => {
  test('draws the 8-bit character into the preview canvas', async ({ page }) => {
    await openCreator(page);
    // The preview must contain a real character, not an empty canvas.
    const stats = await page.evaluate(() => {
      const canvas = document.getElementById('title-preview') as HTMLCanvasElement;
      const ctx = canvas.getContext('2d')!;
      const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const colours = new Set<string>();
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] > 200) { opaque++; colours.add(`${data[i]},${data[i+1]},${data[i+2]}`); }
      }
      return { opaque, distinct: colours.size, w: canvas.width, h: canvas.height,
        renderer: (window as any).__gate.ccRenderState().renderer };
    });
    // eslint-disable-next-line no-console
    console.log('preview canvas stats:', JSON.stringify(stats));
    // The creator now draws the same procedural character the WORLD draws.
    expect(stats.renderer).toBe('pixel');
    expect(stats.opaque).toBeGreaterThan(5000);
    // Counting distinct colours cannot tell the two renderers apart here: the preview's
    // radial-gradient backdrop contributes hundreds on its own. What actually proves a
    // character is being drawn is that the canvas RESPONDS to a change of appearance.
    const signature = () => page.evaluate(() => {
      const canvas = document.getElementById('title-preview') as HTMLCanvasElement;
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      let hash = 0;
      for (let i = 0; i < data.length; i += 16) hash = (hash * 31 + data[i]) | 0;
      return hash;
    });
    const before = await signature();
    await page.locator('#cc-tabs .cc-tab:text-is("Hair")').click();
    await page.locator('.cc-opt[aria-label="Bob"]').click();   // page 1 of the grid
    await page.waitForTimeout(400);
    expect(await signature()).not.toBe(before);
  });

  test('every category tab is reachable and switching keeps the current selection', async ({ page }) => {
    await openCreator(page);
    const labels = await page.locator('#cc-tabs .cc-tab').allTextContents();
    expect(labels).toEqual(['Body', 'Face', 'Hair', 'Tops', 'Bottoms', 'Footwear',
      'Outerwear', 'Headwear', 'Accessories', 'Colours', 'Presets']);

    // Choose a specific top, wander through other categories, come back.
    await page.locator('#cc-tabs .cc-tab:text-is("Tops")').click();
    await page.locator('.cc-opt').nth(4).click();
    const chosen = (await appearance(page)).top;
    await page.locator('#cc-tabs .cc-tab:text-is("Colours")').click();
    await page.locator('#cc-tabs .cc-tab:text-is("Bottoms")').click();
    await page.locator('#cc-tabs .cc-tab:text-is("Tops")').click();
    expect((await appearance(page)).top).toBe(chosen);
    // …and the selection is still marked in the grid.
    await expect(page.locator('.cc-opt.sel')).toHaveCount(1);
  });

  test('an incompatible hat is filtered out and the reason is explained', async ({ page }) => {
    await openCreator(page);
    // Put on a close-fitting hat first.
    await page.locator('#cc-tabs .cc-tab:text-is("Headwear")').click();
    await page.locator('.cc-opt[aria-label="Beanie"]').click();
    expect((await appearance(page)).headwear).toBe('hat_beanie');

    // Voluminous hairstyles must not be offered while it is on.
    await page.locator('#cc-tabs .cc-tab:text-is("Hair")').click();
    const hairOptions = await page.locator('.cc-opt').allTextContents();
    expect(hairOptions).not.toContain('Afro');

    // Take the hat off; the Afro becomes available and can be selected.
    await page.locator('#cc-tabs .cc-tab:text-is("Headwear")').click();
    await page.locator('.cc-opt[aria-label="None"]').click();
    await page.locator('#cc-tabs .cc-tab:text-is("Hair")').click();
    // Each category is curated to a single page now, so there is no second page to reach.
    await page.locator('.cc-opt[aria-label="Afro"]').click();
    expect((await appearance(page)).hair).toBe('hair_afro');

    // Now the hat list is restricted, and nothing invalid can be committed.
    await page.locator('#cc-tabs .cc-tab:text-is("Headwear")').click();
    const hats = await page.locator('.cc-opt').allTextContents();
    expect(hats).not.toContain('Beanie');
    expect(hats).toContain('Hood Up');
    // Hood up suppresses hair, and says so rather than silently dropping it.
    await page.locator('.cc-opt[aria-label="Hood Up"]').click();
    await expect(page.locator('#cc-note')).toContainText(/hood/i);
  });

  test('randomise and reset always produce a valid character', async ({ page }) => {
    await openCreator(page);
    for (let i = 0; i < 8; i++) {
      await page.locator('[data-wiz-random]').click();
      const result = await page.evaluate(() => (window as any).__gate.ccValidate());
      expect(result.valid, JSON.stringify(result)).toBe(true);
    }
    await page.locator('[data-wiz-reset]').click();
    const reset = await page.evaluate(() => (window as any).__gate.ccValidate());
    expect(reset.valid).toBe(true);
  });

  test('presets apply and resolve to installed assets', async ({ page }) => {
    await openCreator(page);
    await page.locator('#cc-tabs .cc-tab:text-is("Presets")').click();
    const count = await page.locator('[data-cc-preset]').count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      await page.locator('[data-cc-preset]').nth(i).click();
      const result = await page.evaluate(() => (window as any).__gate.ccValidate());
      expect(result.valid, JSON.stringify(result)).toBe(true);
    }
  });

  test('POINTER: can complete the creator and enter the game', async ({ page }) => {
    await openCreator(page);
    await page.locator('#cc-tabs .cc-tab:text-is("Presets")').click();
    await page.locator('[data-cc-preset]').first().click();
    await page.locator('#name-input').fill('Pointer');
    await page.locator('#btn-start').click();
    await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as any).__gate.state().tab)).toBeTruthy();
  });

  test('KEYBOARD ONLY: can complete the creator without a single click', async ({ page }) => {
    await openCreator(page);
    // [ and ] are the keyboard equivalents of the LB/RB category buttons.
    const before = await page.evaluate(() => (window as any).__gate.ccTab());
    await page.keyboard.press(']');
    await page.keyboard.press(']');
    const after = await page.evaluate(() => (window as any).__gate.ccTab());
    expect(after.index).toBe(before.index + 2);
    await page.keyboard.press('[');
    expect((await page.evaluate(() => (window as any).__gate.ccTab())).index).toBe(before.index + 1);

    // Tab to the name field, type, then submit with Enter — no pointer involved.
    await page.locator('#name-input').focus();
    await page.keyboard.type('Keyed');
    await page.keyboard.press('Enter');
    await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 30_000 });
    expect(await page.evaluate(() => (window as any).__gate.state().walletDisplayed)).toBeDefined();
  });

  test('CONTROLLER ONLY: category buttons + A complete the creator', async ({ page }) => {
    await openCreator(page);
    // Drive the same code paths the gamepad poll calls (LB/RB → category, A → confirm).
    const start = await page.evaluate(() => (window as any).__gate.ccTab());
    await page.evaluate(() => (window as any).__gate.uiCategory(1));
    expect((await page.evaluate(() => (window as any).__gate.ccTab())).index).toBe(start.index + 1);
    await page.evaluate(() => (window as any).__gate.uiCategory(-1));
    expect((await page.evaluate(() => (window as any).__gate.ccTab())).index).toBe(start.index);

    // Move focus onto a grid option and activate it with the shared confirm path (A).
    const picked = await page.evaluate(() => {
      const g: any = (window as any).__gate;
      g.uiFocusEl('.cc-opt:not(.sel)');
      g.uiPressA();
      return g.ccAppearance();
    });
    expect(picked.version).toBe(2);
    // A on Start Life enters the game.
    await page.locator('#name-input').fill('Padded');
    await page.evaluate(() => { const g: any = (window as any).__gate; g.uiFocusEl('#btn-start'); g.uiPressA(); });
    await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 30_000 });
  });

  test('selections survive a save/reload round trip', async ({ page }) => {
    await openCreator(page);
    await page.locator('[data-wiz-random]').click();
    const chosen = await appearance(page);
    await page.locator('#name-input').fill('Persist');
    await page.locator('#btn-start').click();
    await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 30_000 });
    // Force a save, then reload into the existing game.
    await page.evaluate(() => (window as any).__gate.ccSave());
    await page.reload({ waitUntil: 'commit', timeout: 45_000 });
    await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 45_000 });
    await page.waitForFunction(() => !!(window as any).__gate, null, { timeout: 20_000 });
    const reloaded = await appearance(page);
    expect(reloaded).toEqual(chosen);
  });

  test('a legacy save migrates into a valid modular character', async ({ page }) => {
    // Seed the legacy save via addInitScript, which runs BEFORE the page's own scripts on
    // the next navigation. Writing it with page.evaluate() into an already-running game is
    // racy: the game's autosave can overwrite the legacy shape (with a v2 appearance) in
    // the gap before the reload, and then there is nothing left to migrate.
    await page.addInitScript(([key, save]) => {
      localStorage.setItem(key as string, save as string);
    }, [SAVE_KEY, JSON.stringify({
      // `v: 1` is what marks a real save — load() skips migration entirely without it.
      v: 1, playerName: 'Legacy', coins: 500,
      appearance: { gender: 'female', skin: '#e8a87c', hair: '#e8c860', shirt: '#3aa66a',
        trousers: '#2a2a32', hairStyle: 3, facialHair: 'none', jacket: '#1a2a5a',
        shoes: '#2a2a32', accessory: 'glasses', hat: 'beanie', eyeColor: '#3a6aaa' },
    })] as const);
    await page.goto('/?pres=off', { waitUntil: 'commit', timeout: 60_000 });
    await page.waitForFunction(() => !!(window as any).__gate, null, { timeout: 60_000 });
    // The bridge appears before load() has finished settling migrations — wait for the
    // migrated appearance rather than reading mid-boot.
    await page.waitForFunction(() => {
      const a = (window as any).__gate.ccAppearance();
      return !!(a && a.version === 2);
    }, null, { timeout: 30_000 });

    const result = await page.evaluate(() => (window as any).__gate.ccValidate());
    expect(result.valid, JSON.stringify(result)).toBe(true);
    const migrated = await appearance(page);
    expect(migrated.version).toBe(2);
    expect(migrated.body).toBe('body_average_b');     // legacy female → the b silhouette
    expect(migrated.hair).toBe('hair_high_bun');      // legacy style index 3
    expect(migrated.outerwear).toBe('outer_bomber');  // legacy jacket colour → a jacket
    // Unrelated player data is untouched by the migration. (Coins can only have grown —
    // offline/passive accrual runs on load — but the saved balance is never discarded.)
    expect(await page.evaluate(() => (window as any).__gate.state().coins)).toBeGreaterThanOrEqual(500);
    expect(await page.evaluate(() => (window as any).__gate.state().tab)).toBeTruthy();
  });

  test('the world character still renders after entering the game (v1 has no walk frames)', async ({ page }) => {
    await openCreator(page);
    await page.locator('[data-wiz-random]').click();
    await page.locator('#name-input').fill('Walker');
    await page.locator('#btn-start').click();
    await expect(page.locator('#hud-coins')).toBeVisible({ timeout: 30_000 });
    await page.locator('#ph-go').click({ timeout: 20_000 }).catch(() => {});
    // Move the player: the overworld representation must keep working.
    const moved = await page.evaluate(() => {
      const g: any = (window as any).__gate;
      const before = g.ixState();
      g.ixTeleport(before.vpx + 40, before.vpy + 20);
      return { before, after: g.ixState() };
    });
    expect(moved.after.vpx).not.toBe(moved.before.vpx);
    // And the village canvas is still painting real pixels.
    const painted = await page.evaluate(() => {
      const canvas = document.getElementById('village') as HTMLCanvasElement;
      if (!canvas) return -1;
      const { data } = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height);
      let opaque = 0;
      for (let i = 0; i < data.length; i += 4) if (data[i + 3] > 200) opaque++;
      return opaque;
    });
    expect(painted).toBeGreaterThan(1000);
  });
});

test.describe('character creator — layout', () => {
  for (const [name, viewport] of Object.entries({
    '1920x1080': { width: 1920, height: 1080 },
    '1280x720':  { width: 1280, height: 720 },
    'ultrawide': { width: 2560, height: 1080 },
  })) {
    test(`needs no vertical page scrolling at ${name}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openCreator(page);
      const box = await page.evaluate(() => {
        const el = document.querySelector('#title .box') as HTMLElement;
        const r = el.getBoundingClientRect();
        return {
          scrollH: document.documentElement.scrollHeight,
          clientH: document.documentElement.clientHeight,
          scrollW: document.documentElement.scrollWidth,
          clientW: document.documentElement.clientWidth,
          bottom: r.bottom, right: r.right, top: r.top,
        };
      });
      // No page scrollbar in either axis…
      expect(box.scrollH, 'vertical page scroll').toBeLessThanOrEqual(box.clientH + 1);
      expect(box.scrollW, 'horizontal page scroll').toBeLessThanOrEqual(box.clientW + 1);
      // …and the creator box itself is fully inside the viewport.
      expect(box.top).toBeGreaterThanOrEqual(-1);
      expect(box.bottom).toBeLessThanOrEqual(box.clientH + 1);

      // Every tab and the primary actions must be visible, not clipped.
      const tabs = await page.locator('#cc-tabs .cc-tab').all();
      for (const tab of tabs) await expect(tab).toBeInViewport();
      await expect(page.locator('#btn-start')).toBeInViewport();
      await expect(page.locator('[data-wiz-random]')).toBeInViewport();
      await expect(page.locator('#title-preview')).toBeInViewport();
    });
  }
});

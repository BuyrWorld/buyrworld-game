// Measure every head-attached layer in the character pack and emit a calibration table.
//
//   node scripts/measure-character-layers.mjs
//   → src/data/characterCreator/layerCalibration.json
//
// WHY THIS EXISTS
// The pack's hair, facial-hair and headwear layers are authored at inconsistent scales and
// centres relative to the body's head. Measured against body_average_a, whose skull is
// ~91px wide (hair_buzz hugs it exactly), hair ranges up to 160px wide and several beards
// sit a few pixels off-centre. Oversized hair also draws OVER the facial layer (hair comes
// after facial in the manifest's render order), which is what made a full beard read as a
// collar: the afro covered its upper half.
//
// This is NOT a compositing bug — our composite is pixel-identical in SHAPE to the pack's
// own rendered presets (verified: 0% alpha difference). It is the authored art. Until the
// art is re-cut, the game applies the correction in this table, computed from real pixels.
//
// Reads the PNGs straight off disk through file://, deliberately avoiding a dev server:
// on a OneDrive-synced checkout Vite's publicFiles set is invalidated by sync events and
// silently serves index.html for assets, which would produce a garbage calibration.
import { chromium } from '@playwright/test';
import { writeFileSync, readFileSync, unlinkSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join, dirname, resolve } from 'node:path';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(root, 'src', 'data', 'characterCreator', 'layerCalibration.json');

// Reference geometry, measured from body_average_a (the pack's own reference body).
const HEAD_CX = 191;   // head centre-x; hair sits at 189–192 across the set
const HEAD_TOP = 26;   // top of the skull (where hair_buzz begins)
const SKULL_W = 91;    // hair_buzz bbox width — the bare skull
// How much wider than the skull each category may be. Hair legitimately has volume;
// beards should hug the jaw; hats sit over the skull with a brim.
const MAX_W = { hair: 1.34, facial: 1.02, headwear: 1.42 };
// Chin line, measured from the skin masks (head spans y30→107, cheeks widest at y69).
const CHIN_Y = 107;
// A full beard may hang a little past the jaw, but not onto the collarbone.
const BEARD_OVERHANG = 8;
// Only facial HAIR is re-seated on the jaw. Freckles, blush, eyeliner, lipstick and
// beauty marks are positioned features — moving them would slide them off the face.
const IS_BEARD = /beard|stubble|chinstrap|goatee|moustache/;
// Only re-centre features wide enough to be symmetric. Beauty marks, cheek scars, brow
// scars and single piercings are authored off-centre ON PURPOSE — centring a mole would
// put it in the middle of the face.
const MIN_W_TO_RECENTRE = 60;

const manifest = JSON.parse(readFileSync(join(root, 'src/data/characterCreator/manifest.json'), 'utf8'));
const posix = p => p.replace(/\\/g, '/');
const assetBase = `file:///${posix(join(root, 'public', 'assets', 'character-creator'))}`;
const shim = join(root, 'public', '__measure.html');

let browser;
try {
  writeFileSync(shim, '<!doctype html><meta charset="utf-8"><title>measure</title>');
  // Without this, file:// images taint the canvas and getImageData throws.
  browser = await chromium.launch({ args: ['--allow-file-access-from-files'] });
  const page = await (await browser.newContext()).newPage();
  await page.goto(`file:///${posix(shim)}`, { timeout: 120_000 });

  const boxes = await page.evaluate(async ({ base, groups }) => {
    const load = src => new Promise(res => {
      const i = new Image(); i.onload = () => res(i); i.onerror = () => res(null); i.src = src;
    });
    const out = {};
    for (const [dir, ids] of Object.entries(groups)) {
      for (const id of ids) {
        const img = await load(`${base}/${dir}/${id}.png`);
        if (!img) { out[id] = null; continue; }
        const c = document.createElement('canvas');
        c.width = img.naturalWidth; c.height = img.naturalHeight;
        const x = c.getContext('2d', { willReadFrequently: true });
        x.drawImage(img, 0, 0);
        const d = x.getImageData(0, 0, c.width, c.height).data;
        let minX = 1e9, minY = 1e9, maxX = -1, maxY = -1;
        for (let i = 0; i < d.length; i += 4) {
          if (d[i + 3] < 12) continue;
          const idx = i / 4, px = idx % c.width, py = (idx / c.width) | 0;
          if (px < minX) minX = px; if (px > maxX) maxX = px;
          if (py < minY) minY = py; if (py > maxY) maxY = py;
        }
        out[id] = maxX < 0 ? null
          : { x: minX, y: minY, w: maxX - minX + 1, h: maxY - minY + 1,
              cx: (minX + maxX) / 2, bottom: maxY };
      }
    }
    return out;
  }, { base: assetBase, groups: { hair: manifest.hair, facial: manifest.facial, headwear: manifest.headwear } });

  const missing = Object.entries(boxes).filter(([, v]) => !v).map(([k]) => k);
  if (missing.length) throw new Error(`could not read ${missing.length} layers: ${missing.slice(0, 5).join(', ')}…`);

  const categoryOf = id =>
    manifest.hair.includes(id) ? 'hair' : manifest.facial.includes(id) ? 'facial' : 'headwear';

  const calibration = {};
  const rows = [];
  for (const [id, box] of Object.entries(boxes)) {
    const category = categoryOf(id);
    // Shrink only when wider than the category allows. Never scale UP: enlarging authored
    // art just softens it.
    const scale = Math.min(1, (SKULL_W * MAX_W[category]) / box.w);
    // Scaling is about the head anchor (HEAD_CX, HEAD_TOP), so a layer shrinks towards the
    // skull rather than the frame centre — which by itself lifts an over-long beard back
    // onto the jaw. dx then removes any residual horizontal drift.
    const scaledCx = HEAD_CX + (box.cx - HEAD_CX) * scale;
    const dx = box.w >= MIN_W_TO_RECENTRE ? Math.round(HEAD_CX - scaledCx) : 0;
    // Beards are authored hanging well below the jaw — face_full_beard reaches y=155 when
    // the chin is at 107, which renders as a collar rather than a beard. Re-seat the
    // bottom of the beard on the jaw line.
    let dy = 0;
    if (category === 'facial' && IS_BEARD.test(id)) {
      const scaledBottom = HEAD_TOP + (box.bottom - HEAD_TOP) * scale;
      if (scaledBottom > CHIN_Y + BEARD_OVERHANG) dy = Math.round(CHIN_Y + BEARD_OVERHANG - scaledBottom);
    }
    const adjusted = scale !== 1 || dx !== 0 || dy !== 0;
    if (adjusted) calibration[id] = { scale: +scale.toFixed(4), dx, dy };
    rows.push({ id, category, w: box.w, cx: box.cx, scale: +scale.toFixed(3), dx, dy, adjusted });
  }

  rows.sort((a, b) => a.category.localeCompare(b.category) || b.w - a.w);
  console.log('id                        cat        w     cx  scale    dx   dy');
  for (const r of rows) {
    console.log(`${r.id.padEnd(24)} ${r.category.padEnd(9)} ${String(r.w).padStart(3)} ` +
      `${String(r.cx).padStart(6)}  ${r.scale.toFixed(3)} ${String(r.dx).padStart(5)} ${String(r.dy).padStart(4)}` +
      `${r.adjusted ? '' : '   (unchanged)'}`);
  }

  writeFileSync(OUT, JSON.stringify({
    _comment: 'GENERATED by scripts/measure-character-layers.mjs — do not hand-edit. Corrects ' +
      'head-attached pack layers authored oversized or off-centre relative to the body. ' +
      'scale is applied about the head anchor; dx is in frame pixels.',
    reference: { headCx: HEAD_CX, headTop: HEAD_TOP, skullWidth: SKULL_W,
      maxWidthRatio: MAX_W, minWidthToRecentre: MIN_W_TO_RECENTRE, chinY: CHIN_Y },
    layers: calibration,
  }, null, 2) + '\n');
  console.log(`\n${Object.keys(calibration).length} of ${rows.length} layers corrected`);
  console.log(`→ ${OUT}`);
} finally {
  if (browser) await browser.close();
  try { unlinkSync(shim); } catch (e) {}
}

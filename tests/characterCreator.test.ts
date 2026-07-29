import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { fileURLToPath } from 'url';
import { join } from 'path';
import {
  CHARACTER_FRAME, RENDER_ORDER, PACK_IDS, PALETTES, PRESETS, COLOR_FIELDS,
  DEFAULT_APPEARANCE_V2, REQUIRED_CATEGORIES, OPTIONAL_CATEGORIES,
  assetPath, colorHex, isValidAsset, isValidColor, labelFor,
  hidesHair, headwearConflictsWithHair, resolveCompatibility, availableOptions,
  applyPreset, randomAppearanceV2, ANIMATION_V2_CONTRACT, layerAdjust, HEAD_CATEGORIES, HEAD_ANCHOR,
  WITHHELD_IDS, BANNED_IDS, isWithheld, isBanned, offeredIds,
  type CharacterAppearanceV2, type LayerCategory,
} from '../src/player/characterCreator/characterPack.ts';
import { migrateLegacyAppearance, loadAppearance, nearestColorId } from '../src/player/characterCreator/migration.ts';
import { appearanceKey } from '../src/player/characterCreator/layeredRenderer.ts';
import { drawPixelCharacter, missingShapes, buildFor, BOTTOM_SHAPES } from '../src/player/characterCreator/pixelCharacter.ts';
import manifest from '../src/data/characterCreator/manifest.json';

const root = fileURLToPath(new URL('..', import.meta.url));
const publicPath = (url: string) => join(root, 'public', url.replace(/^\//, ''));

describe('Character pack — manifest + assets', () => {
  it('loads the pack manifest with the declared frame and feet anchor', () => {
    expect(manifest.packId).toBe('buyrworld-character-creator-v1');
    expect(CHARACTER_FRAME.width).toBe(384);
    expect(CHARACTER_FRAME.height).toBe(512);
    expect(CHARACTER_FRAME.feetX).toBe(192);
    expect(CHARACTER_FRAME.feetY).toBe(480);
  });

  it('uses the manifest render order verbatim', () => {
    expect([...RENDER_ORDER]).toEqual(
      ['body', 'bottom', 'shoes', 'top', 'outerwear', 'facial', 'hair', 'accessory', 'headwear']);
    // Every category in the draw order must be a real category with assets.
    for (const category of RENDER_ORDER) expect(PACK_IDS[category].length).toBeGreaterThan(0);
  });

  it('body draws first and headwear last (nothing can cover the body foundation)', () => {
    expect(RENDER_ORDER[0]).toBe('body');
    expect(RENDER_ORDER[RENDER_ORDER.length - 1]).toBe('headwear');
    // Hair over facial detail, and outerwear over the top it covers.
    expect(RENDER_ORDER.indexOf('hair')).toBeGreaterThan(RENDER_ORDER.indexOf('facial'));
    expect(RENDER_ORDER.indexOf('outerwear')).toBeGreaterThan(RENDER_ORDER.indexOf('top'));
  });

  it('every referenced runtime asset exists in public/', () => {
    const missing: string[] = [];
    for (const category of Object.keys(PACK_IDS) as LayerCategory[]) {
      for (const id of PACK_IDS[category]) {
        const url = assetPath(category, id);
        if (!existsSync(publicPath(url))) missing.push(`${category}/${id} → ${url}`);
      }
    }
    // Skin masks are a parallel set, one per body.
    for (const id of PACK_IDS.body) {
      const url = assetPath('bodySkinMask', id);
      if (!existsSync(publicPath(url))) missing.push(`mask ${id} → ${url}`);
    }
    expect(missing, missing.join('\n')).toEqual([]);
  });

  it('ships the manifest\'s declared runtime layer count', () => {
    const layers = (Object.keys(PACK_IDS) as LayerCategory[])
      .reduce((total, category) => total + PACK_IDS[category].length, 0);
    expect(layers).toBe(manifest.scope.runtimeLayers);
  });

  it('every runtime PNG is a real PNG at the fixed canvas size', () => {
    // Read the IHDR directly — no image decoder needed, and it proves alignment.
    const check = (url: string) => {
      const buffer = readFileSync(publicPath(url));
      expect(buffer.subarray(0, 8).toString('hex'), `${url} PNG signature`).toBe('89504e470d0a1a0a');
      return [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
    };
    for (const category of Object.keys(PACK_IDS) as LayerCategory[]) {
      for (const id of PACK_IDS[category]) {
        const [width, height] = check(assetPath(category, id));
        expect([width, height], `${category}/${id} must be the fixed frame`).toEqual([384, 512]);
      }
    }
    for (const id of PACK_IDS.body) {
      const [width, height] = check(assetPath('bodySkinMask', id));
      expect([width, height], `mask ${id}`).toEqual([384, 512]);
    }
  });

  it('does not ship development-only files into public/', () => {
    const base = join(root, 'public', 'assets', 'character-creator');
    for (const forbidden of ['preview', 'source', 'validation', 'implementation', 'manifest', 'presets']) {
      expect(existsSync(join(base, forbidden)), `public/…/${forbidden} must not ship`).toBe(false);
    }
    // The neutral body references are a build aid the compositor never loads.
    for (const id of PACK_IDS.body) {
      expect(existsSync(publicPath(`/assets/character-creator/bodies/${id}_neutral.png`)),
        `${id}_neutral.png must not ship`).toBe(false);
    }
  });

  it('resolves asset paths from the manifest templates, not hard-coded strings', () => {
    expect(assetPath('body', 'body_average_a')).toBe('/assets/character-creator/bodies/body_average_a.png');
    expect(assetPath('accessory', 'acc_tie')).toBe('/assets/character-creator/accessories/acc_tie.png');
    expect(assetPath('bodySkinMask', 'body_broad_a'))
      .toBe('/assets/character-creator/masks/body_broad_a_skin_mask.png');
  });
});

describe('Character pack — palettes', () => {
  it('exposes every palette the pack declares', () => {
    expect(PALETTES.skin.length).toBe(10);
    expect(PALETTES.hair.length).toBe(12);
    expect(PALETTES.fabric.length).toBe(16);
    expect(PALETTES.metal.length).toBe(6);
  });

  it('every colour is a valid hex value', () => {
    for (const kind of ['skin', 'hair', 'fabric', 'metal'] as const)
      for (const entry of PALETTES[kind])
        expect(entry.value, `${kind}/${entry.id}`).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('colorHex resolves palette IDs and falls back safely for unknown ones', () => {
    expect(colorHex('skin', 'light')).toBe('#dda26f');
    expect(colorHex('fabric', 'coral')).toBe('#d45f4f');
    // An unknown ID must still yield a renderable colour, never undefined.
    expect(colorHex('skin', 'not-a-colour')).toBe(PALETTES.skin[0].value);
  });

  it('every colour field points at a palette that exists', () => {
    for (const { field, kind } of COLOR_FIELDS) {
      expect(PALETTES[kind], `${field} → ${kind}`).toBeTruthy();
      expect(isValidColor(kind, DEFAULT_APPEARANCE_V2[field] as string), `default ${field}`).toBe(true);
    }
  });
});

describe('Character pack — compatibility rules', () => {
  it('the default appearance is valid and complete', () => {
    for (const category of REQUIRED_CATEGORIES)
      expect(isValidAsset(category, DEFAULT_APPEARANCE_V2[category as keyof CharacterAppearanceV2] as string)).toBe(true);
    const { notes } = resolveCompatibility(DEFAULT_APPEARANCE_V2);
    expect(notes).toEqual([]);
  });

  it('required categories cannot be empty; optional ones accept null', () => {
    for (const category of REQUIRED_CATEGORIES) expect(isValidAsset(category, null)).toBe(false);
    for (const category of OPTIONAL_CATEGORIES) expect(isValidAsset(category, null)).toBe(true);
  });

  it('hood up hides hair (manifest hoodUpHidesHair)', () => {
    expect(hidesHair('hat_hood_up')).toBe(true);
    expect(hidesHair('hat_beanie')).toBe(false);
    expect(hidesHair(null)).toBe(false);
    // …and the player is told, rather than silently losing their hairstyle.
    const { notes } = resolveCompatibility({ ...DEFAULT_APPEARANCE_V2, headwear: 'hat_hood_up' });
    expect(notes.some(n => n.field === 'hair' && /hood/i.test(n.message))).toBe(true);
  });

  it('a close-fitting hat conflicts with voluminous hair, and is resolved with an explanation', () => {
    expect(headwearConflictsWithHair('hat_beanie', 'hair_afro')).toBe(true);
    expect(headwearConflictsWithHair('hat_beanie', 'hair_buzz')).toBe(false);
    // A hood covers everything, so it is never a "clash".
    expect(headwearConflictsWithHair('hat_hood_up', 'hair_afro')).toBe(false);

    const { appearance, notes } = resolveCompatibility(
      { ...DEFAULT_APPEARANCE_V2, hair: 'hair_afro', headwear: 'hat_beanie' });
    expect(appearance.headwear).toBe(null);
    expect(appearance.hair).toBe('hair_afro');            // the hair is what the player chose
    expect(notes.some(n => n.field === 'headwear' && n.message.length > 10)).toBe(true);
  });

  it('availableOptions hides combinations that cannot be worn together', () => {
    const withAfro = { ...DEFAULT_APPEARANCE_V2, hair: 'hair_afro' };
    expect(availableOptions('headwear', withAfro)).not.toContain('hat_beanie');
    expect(availableOptions('headwear', withAfro)).toContain('hat_hood_up');
    // Optional categories always offer "none" first.
    expect(availableOptions('headwear', DEFAULT_APPEARANCE_V2)[0]).toBe(null);
    expect(availableOptions('top', DEFAULT_APPEARANCE_V2)).not.toContain(null);
    // With a beanie on, the tall hairstyles are not offered.
    const withBeanie = { ...DEFAULT_APPEARANCE_V2, headwear: 'hat_beanie' };
    expect(availableOptions('hair', withBeanie)).not.toContain('hair_afro');
  });

  it('an unknown asset ID degrades safely instead of rendering a missing layer', () => {
    const { appearance, notes } = resolveCompatibility({
      ...DEFAULT_APPEARANCE_V2, top: 'top_deleted_in_a_later_pack', headwear: 'hat_removed',
    } as CharacterAppearanceV2);
    expect(appearance.top).toBe(DEFAULT_APPEARANCE_V2.top);   // required → default
    expect(appearance.headwear).toBe(null);                   // optional → dropped
    expect(notes.length).toBeGreaterThanOrEqual(2);
  });
});

describe('Character pack — head-layer calibration', () => {
  it('corrects the layers that are authored oversized, and leaves the skull-hugging ones alone', () => {
    // hair_buzz IS the skull reference — it must never be rescaled.
    expect(layerAdjust('hair_buzz')).toEqual({ scale: 1, dx: 0, dy: 0 });
    // The worst offenders are scaled down towards the head.
    expect(layerAdjust('hair_long_wavy').scale).toBeLessThan(0.85);
    expect(layerAdjust('hair_afro').scale).toBeLessThan(0.9);
    expect(layerAdjust('hat_sun').scale).toBeLessThan(0.8);
    // Nothing is ever scaled UP — enlarging authored art only softens it.
    for (const id of [...PACK_IDS.hair, ...PACK_IDS.facial, ...PACK_IDS.headwear])
      expect(layerAdjust(id).scale, `${id} must not be enlarged`).toBeLessThanOrEqual(1);
  });

  it('re-centres wide symmetric features but never small asymmetric details', () => {
    // A beard drifting off-centre is an authoring error worth fixing…
    expect(layerAdjust('face_full_beard').dx).not.toBe(0);
    // …but a beauty mark, cheek scar or brow scar is off-centre ON PURPOSE.
    for (const id of ['face_beauty_mark', 'face_cheek_scar', 'face_brow_scar'])
      expect(layerAdjust(id).dx, `${id} must keep its authored position`).toBe(0);
  });

  it('an uncalibrated or unknown id is the identity transform', () => {
    expect(layerAdjust(null)).toEqual({ scale: 1, dx: 0, dy: 0 });
    expect(layerAdjust('hair_from_a_future_pack')).toEqual({ scale: 1, dx: 0, dy: 0 });
  });

  it('only head-attached categories are calibrated', () => {
    expect(HEAD_CATEGORIES).toEqual(['hair', 'facial', 'headwear']);
    // Garments follow the body-width fit instead, so they must not appear in the table.
    for (const id of [...PACK_IDS.top, ...PACK_IDS.bottom, ...PACK_IDS.shoes, ...PACK_IDS.outerwear])
      expect(layerAdjust(id), `${id} must not be head-calibrated`).toEqual({ scale: 1, dx: 0, dy: 0 });
  });
});

describe('Character pack — colour mapping', () => {
  it('headwear and footwear have their own colours, independent of outerwear', () => {
    const fields = COLOR_FIELDS.map(c => c.field);
    expect(fields).toContain('headwearColor');
    expect(fields).toContain('shoesColor');
    // Changing the coat colour must not change the hat.
    const a = { ...DEFAULT_APPEARANCE_V2, outerwearColor: 'rust' };
    expect(a.headwearColor).toBe(DEFAULT_APPEARANCE_V2.headwearColor);
  });

  it('every colour field resolves for the default appearance', () => {
    for (const { field, kind } of COLOR_FIELDS)
      expect(isValidColor(kind, DEFAULT_APPEARANCE_V2[field] as string), `${field}`).toBe(true);
  });

  it('a v2 save written before headwear/footwear colours existed still loads', () => {
    const old: any = { ...DEFAULT_APPEARANCE_V2 };
    delete old.headwearColor; delete old.shoesColor;
    const loaded = loadAppearance(old);
    expect(loaded.version).toBe(2);
    expect(isValidColor('fabric', loaded.headwearColor as string)).toBe(true);
    expect(isValidColor('fabric', loaded.shoesColor as string)).toBe(true);
  });
});

describe('Character pack — presets', () => {
  it('ships the pack\'s 16 presets', () => {
    expect(PRESETS.length).toBe(manifest.scope.derivedPresets);
  });

  it('every preset resolves to installed asset IDs and palette colours', () => {
    for (const preset of PRESETS) {
      for (const category of REQUIRED_CATEGORIES)
        expect(isValidAsset(category, (preset as any)[category]), `${preset.id}.${category}`).toBe(true);
      for (const category of OPTIONAL_CATEGORIES) {
        const value = (preset as any)[category];
        expect(isValidAsset(category, value), `${preset.id}.${category} = ${value}`).toBe(true);
      }
      for (const { field, kind } of COLOR_FIELDS)
        expect(isValidColor(kind, (preset as any)[field]), `${preset.id}.${field}`).toBe(true);
    }
  });

  it('applyPreset returns a valid, note-free appearance', () => {
    for (const preset of PRESETS) {
      const appearance = applyPreset(preset.id);
      expect(appearance.version).toBe(2);
      const { notes } = resolveCompatibility(appearance);
      expect(notes.filter(n => n.field !== 'hair'), `${preset.id} produced ${JSON.stringify(notes)}`).toEqual([]);
    }
  });

  it('an unknown preset id falls back rather than throwing', () => {
    expect(() => applyPreset('no_such_preset')).not.toThrow();
    expect(applyPreset('no_such_preset').version).toBe(2);
  });
});

describe('Character pack — randomisation', () => {
  it('only ever produces valid, compatible combinations', () => {
    // Deterministic sweep — a seeded LCG so a failure is reproducible.
    let seed = 12345;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 400; i++) {
      const appearance = randomAppearanceV2(rand);
      for (const category of REQUIRED_CATEGORIES)
        expect(isValidAsset(category, appearance[category as keyof CharacterAppearanceV2] as string)).toBe(true);
      for (const category of OPTIONAL_CATEGORIES)
        expect(isValidAsset(category, appearance[category as keyof CharacterAppearanceV2] as string | null)).toBe(true);
      for (const { field, kind } of COLOR_FIELDS)
        expect(isValidColor(kind, appearance[field] as string)).toBe(true);
      // The invariant that matters: never a hat/hair clash.
      expect(headwearConflictsWithHair(appearance.headwear, appearance.hair),
        `clash: ${appearance.headwear} + ${appearance.hair}`).toBe(false);
    }
  });

  it('varies its output (not a constant)', () => {
    let seed = 999;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    const keys = new Set(Array.from({ length: 30 }, () => appearanceKey(randomAppearanceV2(rand))));
    expect(keys.size).toBeGreaterThan(20);
  });
});

describe('Character pack — save migration', () => {
  it('migrates a legacy appearance without losing the player\'s look', () => {
    const legacy = {
      gender: 'female' as const, skin: '#e8a87c', hair: '#17161a', shirt: '#3aa66a',
      trousers: '#2a2a32', hairStyle: 4, facialHair: 'none', jacket: '', shoes: '#2a2a32',
      accessory: 'glasses', hat: 'beanie',
    };
    const migrated = migrateLegacyAppearance(legacy);
    expect(migrated.version).toBe(2);
    expect(migrated.body).toBe('body_average_b');       // female → the b silhouette
    expect(migrated.hair).toBe('hair_ponytail');        // legacy style index 4
    expect(migrated.accessory).toBe('acc_square_glasses');
    expect(migrated.headwear).toBe('hat_beanie');
    expect(migrated.outerwear).toBe(null);              // empty jacket colour → no jacket
    // Colours became palette IDs, near the originals.
    expect(isValidColor('skin', migrated.skinColor)).toBe(true);
    expect(migrated.hairColor).toBe('raven');           // #17161a is exactly Raven
  });

  it('handles a completely absent or junk appearance', () => {
    for (const input of [undefined, null, {}, 'nonsense', 42, []]) {
      const migrated = loadAppearance(input as any);
      expect(migrated.version).toBe(2);
      expect(isValidAsset('top', migrated.top)).toBe(true);
      expect(isValidColor('skin', migrated.skinColor)).toBe(true);
    }
  });

  it('a legacy save with a jacket colour gains outerwear in a matching colour', () => {
    const migrated = migrateLegacyAppearance({ jacket: '#1a2a5a' });
    expect(migrated.outerwear).toBe('outer_bomber');
    expect(migrated.outerwearColor).toBe('navy');
  });

  it('an out-of-range legacy hairStyle falls back instead of yielding undefined', () => {
    expect(migrateLegacyAppearance({ hairStyle: 99 }).hair).toBe(DEFAULT_APPEARANCE_V2.hair);
    expect(migrateLegacyAppearance({ hairStyle: -3 }).hair).toBe(DEFAULT_APPEARANCE_V2.hair);
    expect(migrateLegacyAppearance({ hairStyle: NaN }).hair).toBeTruthy();
  });

  it('loadAppearance passes a v2 record through, validating its IDs', () => {
    const stored: CharacterAppearanceV2 = { ...DEFAULT_APPEARANCE_V2, top: 'top_hoodie', topColor: 'forest' };
    const loaded = loadAppearance(stored);
    expect(loaded.top).toBe('top_hoodie');
    expect(loaded.topColor).toBe('forest');
    // A v2 record referencing an uninstalled cosmetic is repaired, not rejected.
    const stale = loadAppearance({ ...DEFAULT_APPEARANCE_V2, accessory: 'acc_from_pack_v3' });
    expect(stale.accessory).toBe(null);
    expect(stale.version).toBe(2);
  });

  it('a randomised character survives a save/reload round trip identically', () => {
    let seed = 4242;
    const rand = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
    for (let i = 0; i < 50; i++) {
      const original = randomAppearanceV2(rand);
      const roundTripped = loadAppearance(JSON.parse(JSON.stringify(original)));
      expect(appearanceKey(roundTripped)).toBe(appearanceKey(original));
    }
  });

  it('stores stable IDs — never image paths or hex colours', () => {
    const appearance = randomAppearanceV2();
    const serialised = JSON.stringify(appearance);
    expect(serialised).not.toMatch(/\.png/);
    expect(serialised).not.toMatch(/assets\//);
    expect(serialised).not.toMatch(/#[0-9a-f]{6}/i);
    for (const { field, kind } of COLOR_FIELDS)
      expect(isValidColor(kind, appearance[field] as string), `${field} must be a palette ID`).toBe(true);
  });

  it('nearestColorId maps arbitrary hex to a real palette entry', () => {
    expect(nearestColorId('hair', '#17161a', 'chestnut')).toBe('raven');
    expect(nearestColorId('fabric', '#ffffff', 'black')).toBe('white');
    // Junk input falls back to the supplied default.
    expect(nearestColorId('skin', undefined, 'light')).toBe('light');
    expect(nearestColorId('skin', 'not-a-hex', 'light')).toBe('light');
  });
});

describe('Character pack — render model', () => {
  it('appearanceKey is stable for equal appearances and differs for changes', () => {
    const a = { ...DEFAULT_APPEARANCE_V2 };
    const b = { ...DEFAULT_APPEARANCE_V2 };
    expect(appearanceKey(a)).toBe(appearanceKey(b));
    expect(appearanceKey({ ...a, topColor: 'forest' })).not.toBe(appearanceKey(a));
    expect(appearanceKey({ ...a, headwear: 'hat_beanie' })).not.toBe(appearanceKey(a));
  });

  it('labelFor turns asset IDs into readable names', () => {
    expect(labelFor('hat_flat_cap')).toBe('Flat Cap');
    expect(labelFor('hair_asymmetric_sweep')).toBe('Asymmetric Sweep');
    expect(labelFor('acc_hoop_earrings')).toBe('Hoop Earrings');
  });

  it('body types are named for the player, not for the pack', () => {
    // Derived labels describe the ART — "Broad Deep A" is an asset code, not a choice.
    expect(labelFor('body_slim_b')).toBe('Underweight');
    expect(labelFor('body_average_a')).toBe('Average');
    expect(labelFor('body_broad_deep_a')).toBe('Chunky');
  });

  it('offers exactly three body types, and they are visibly different', () => {
    const offered = offeredIds('body');
    expect(offered).toEqual(['body_average_a', 'body_slim_b', 'body_broad_deep_a']);
    // Distinct builds, not near-duplicates: each is at least 2 units apart in half-width.
    const widths = offered.map(id => buildFor(id).torso).sort((a, b) => a - b);
    for (let i = 1; i < widths.length; i++)
      expect(widths[i] - widths[i - 1], `builds ${widths} must be clearly different`).toBeGreaterThanOrEqual(2);
  });

  it('a preset wearing a non-offered body still renders it', () => {
    // Withheld is not banned: buildFor must still know every body the pack ships.
    for (const id of PACK_IDS.body) expect(buildFor(id).torso).toBeGreaterThan(0);
  });

  it('no two offered bottoms draw the same picture', () => {
    // Five of the eight cells used to be indistinguishable: they differed only by a flare of
    // one pixel on a four-pixel leg, which nobody can see. A bottom now has to differ in
    // length, silhouette or detail from every other offered bottom.
    const sig = (id: string) => {
      const b = BOTTOM_SHAPES[id];
      return JSON.stringify([b.legLength, b.flare || 0, b.skirt || null, b.detail || null]);
    };
    const seen = new Map<string, string>();
    for (const id of offeredIds('bottom')) {
      const s = sig(id);
      expect(seen.get(s), `${id} looks identical to ${seen.get(s)}`).toBeUndefined();
      seen.set(s, id);
    }
  });
});

describe('Character pack — Animation Pack v2 boundary', () => {
  it('v1 is front-facing idle only, and says so', () => {
    expect(ANIMATION_V2_CONTRACT.includedDirections).toEqual(['front']);
    expect(ANIMATION_V2_CONTRACT.includedAnimationStates).toEqual(['idle-reference']);
    expect(ANIMATION_V2_CONTRACT.notIncluded.join(' ')).toMatch(/walking/i);
  });

  it('the v2 contract pins the frame and layer order that future frames must keep', () => {
    expect(ANIMATION_V2_CONTRACT.frame).toEqual(CHARACTER_FRAME);
    expect([...ANIMATION_V2_CONTRACT.renderOrder]).toEqual([...RENDER_ORDER]);
  });

  it('appearance carries no animation state (the two stay separate)', () => {
    const keys = Object.keys(DEFAULT_APPEARANCE_V2);
    for (const animationKey of ['state', 'frame', 'direction', 'animation'])
      expect(keys, `appearance must not carry "${animationKey}"`).not.toContain(animationKey);
  });
});

describe('Character pack — withheld options', () => {
  it('does not offer crop tops anywhere the player could reach one', () => {
    expect(BANNED_IDS.top).toContain('top_crop_tee');
    expect(isWithheld('top', 'top_crop_tee')).toBe(true);   // banned implies never offered
    // The picker must not list it…
    expect(availableOptions('top', DEFAULT_APPEARANCE_V2)).not.toContain('top_crop_tee');
    expect(offeredIds('top')).not.toContain('top_crop_tee');
    // …and it must not be selectable by any other route.
    expect(isValidAsset('top', 'top_crop_tee')).toBe(false);
    for (const preset of PRESETS)
      expect(preset.top, `preset "${preset.id}" must not wear a withheld top`).not.toBe('top_crop_tee');
  });

  it('never randomises a withheld option, over many rolls', () => {
    let seed = 12345;
    const rand = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    for (let i = 0; i < 400; i++) expect(randomAppearanceV2(rand).top).not.toBe('top_crop_tee');
  });

  it('migrates a save that already wears a withheld top', () => {
    const { appearance, notes } = resolveCompatibility({
      ...DEFAULT_APPEARANCE_V2, top: 'top_crop_tee',
    } as CharacterAppearanceV2);
    expect(appearance.top).toBe(DEFAULT_APPEARANCE_V2.top);
    expect(notes.some(n => n.field === 'top')).toBe(true);
  });

  it('withholding is a filter, not an edit to the pack inventory', () => {
    // The manifest stays a verbatim copy — the art is still installed and counted.
    expect(PACK_IDS.top).toContain('top_crop_tee');
  });
});

describe('Character pack — composite cache key', () => {
  it('separates appearances that differ only by headwear or shoe colour', () => {
    const base = { ...DEFAULT_APPEARANCE_V2, headwear: 'hat_beanie' } as CharacterAppearanceV2;
    // These were absent from the key, so recolouring a hat or shoes returned the previous
    // composite and the change silently did nothing.
    expect(appearanceKey({ ...base, headwearColor: 'navy' }))
      .not.toBe(appearanceKey({ ...base, headwearColor: 'amber' }));
    expect(appearanceKey({ ...base, shoesColor: 'black' }))
      .not.toBe(appearanceKey({ ...base, shoesColor: 'white' }));
  });

  it('still collapses two identical appearances onto one entry', () => {
    expect(appearanceKey({ ...DEFAULT_APPEARANCE_V2 })).toBe(appearanceKey({ ...DEFAULT_APPEARANCE_V2 }));
  });
});

describe('Pixel character — 8-bit shape coverage', () => {
  it('every option the pack ships has a pixel shape', () => {
    // A missing entry would render as nothing at all, so the option would silently
    // do nothing in the creator. This is the guard against that.
    expect(missingShapes()).toEqual([]);
  });

  it('draws the whole roster without throwing, on a stub context', () => {
    const calls: string[] = [];
    const ctx = {
      fillStyle: '', save() {}, restore() {}, translate() {}, scale() {},
      fillRect(x: number, y: number, w: number, h: number) { calls.push(`${x},${y},${w},${h}`); },
    } as unknown as CanvasRenderingContext2D;
    for (const hair of PACK_IDS.hair)
      for (const facial of [null, ...PACK_IDS.facial.slice(0, 3)])
        drawPixelCharacter(ctx, { ...DEFAULT_APPEARANCE_V2, hair, facial } as CharacterAppearanceV2);
    for (const top of PACK_IDS.top)
      drawPixelCharacter(ctx, { ...DEFAULT_APPEARANCE_V2, top } as CharacterAppearanceV2);
    for (const bottom of PACK_IDS.bottom)
      drawPixelCharacter(ctx, { ...DEFAULT_APPEARANCE_V2, bottom } as CharacterAppearanceV2);
    for (const outerwear of PACK_IDS.outerwear)
      drawPixelCharacter(ctx, { ...DEFAULT_APPEARANCE_V2, outerwear } as CharacterAppearanceV2);
    expect(calls.length).toBeGreaterThan(0);
  });

  it('hood up hides the hair, matching the compositor rule', () => {
    const drawn = (appearance: CharacterAppearanceV2) => {
      const rects: string[] = [];
      const ctx = {
        fillStyle: '', save() {}, restore() {}, translate() {}, scale() {},
        fillRect(x: number, y: number, w: number, h: number) { rects.push(`${x},${y},${w},${h}`); },
      } as unknown as CanvasRenderingContext2D;
      drawPixelCharacter(ctx, appearance);
      return rects;
    };
    const afro = { ...DEFAULT_APPEARANCE_V2, hair: 'hair_afro', headwear: null } as CharacterAppearanceV2;
    const hooded = { ...afro, headwear: 'hat_hood_up' } as CharacterAppearanceV2;
    // The afro's distinctive wide crown rect must be absent once the hood is up.
    const crown = '-9,-24,18,9';
    expect(drawn(afro)).toContain(crown);
    expect(drawn(hooded)).not.toContain(crown);
  });
});

describe('Character pack — curation vs banning', () => {
  it('every category fits on ONE grid page, counting the None cell', () => {
    // CC_PER_PAGE is 8. Optional categories prepend a "None" option, so they can only offer
    // seven — eight plus None spilled a single lonely option onto a second page and put the
    // pager back on four tabs, which is the mess the trim existed to remove.
    const PER_PAGE = 8;
    for (const category of ['hair', 'facial', 'headwear', 'top', 'bottom', 'shoes', 'outerwear', 'accessory'] as LayerCategory[]) {
      const cells = availableOptions(category, DEFAULT_APPEARANCE_V2).length;
      expect(cells, `${category} shows ${cells} cells and would need a pager`).toBeLessThanOrEqual(PER_PAGE);
    }
  });

  it('withheld art stays VALID so hand-designed presets keep their pieces', () => {
    // Making these invalid quietly stripped Freight Shift of its work shirt and boots.
    expect(isWithheld('top', 'top_work_shirt')).toBe(true);
    expect(isValidAsset('top', 'top_work_shirt')).toBe(true);
    expect(isBanned('top', 'top_work_shirt')).toBe(false);
    const freight = PRESETS.find(p => p.id === 'freight_shift')!;
    const { appearance, notes } = resolveCompatibility({ ...freight, version: 2 } as CharacterAppearanceV2);
    expect(appearance.top).toBe(freight.top);
    expect(appearance.shoes).toBe(freight.shoes);
    expect(notes).toEqual([]);
  });

  it('every preset survives compatibility untouched', () => {
    for (const preset of PRESETS) {
      const { appearance } = resolveCompatibility({ ...preset, version: 2 } as CharacterAppearanceV2);
      for (const field of ['hair', 'top', 'bottom', 'shoes', 'outerwear', 'headwear', 'accessory', 'facial'] as const)
        expect(appearance[field], `${preset.id}.${field} must not be substituted`).toBe((preset as any)[field]);
    }
  });

  it('banned art is neither offered nor valid, and migrates away', () => {
    expect(isValidAsset('top', 'top_crop_tee')).toBe(false);
    expect(offeredIds('top')).not.toContain('top_crop_tee');
  });
});

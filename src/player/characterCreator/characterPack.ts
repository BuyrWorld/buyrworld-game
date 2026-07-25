// BuyrWorld Character Creator Pack v1 — pure data layer.
//
// The manifest and palettes are shipped VERBATIM from the pack (src/data/characterCreator/)
// and imported here rather than transcribed, so asset IDs, draw order, the frame and the
// fit rules cannot drift from the art. Nothing in this file touches the DOM — the canvas
// compositor lives in layeredRenderer.ts and the UI in main.ts.
//
// Animation Pack v2: this module intentionally describes APPEARANCE ONLY. There is no
// animation state here; see ANIMATION_V2_CONTRACT at the bottom for where frames attach.
import manifest from '../../data/characterCreator/manifest.json';
import palettes from '../../data/characterCreator/palettes.json';
import presetData from '../../data/characterCreator/presets.json';

export const CHARACTER_FRAME = {
  width: manifest.frame.width,
  height: manifest.frame.height,
  feetX: manifest.frame.feetAnchor.x,
  feetY: manifest.frame.feetAnchor.y,
} as const;

/** Draw order, straight from the manifest. Index 0 is drawn first (furthest back). */
export const RENDER_ORDER: readonly LayerCategory[] = manifest.renderOrder as LayerCategory[];

export type LayerCategory =
  | 'body' | 'bottom' | 'shoes' | 'top' | 'outerwear' | 'facial' | 'hair' | 'accessory' | 'headwear';

export type ColorKind = 'skin' | 'hair' | 'fabric' | 'metal';
export interface PaletteEntry { id: string; label: string; value: string }

export const PALETTES: Record<ColorKind, PaletteEntry[]> = {
  skin: palettes.skin, hair: palettes.hair, fabric: palettes.fabric, metal: palettes.metal,
};
export const TINTING = palettes.tinting;

/** Every asset ID the pack installs, by category. */
export const PACK_IDS: Record<LayerCategory, string[]> = {
  body: manifest.body, hair: manifest.hair, top: manifest.top, bottom: manifest.bottom,
  shoes: manifest.shoes, outerwear: manifest.outerwear, headwear: manifest.headwear,
  accessory: manifest.accessory, facial: manifest.facial,
};

const PATHS = manifest.paths as Record<string, string>;
const ASSET_BASE = '/assets/character-creator';

/**
 * Resolve a category + id to its public URL, using the manifest's own path templates.
 * Note `bodySkinMask` takes the BODY id — the manifest template appends `_skin_mask` itself.
 */
export function assetPath(category: LayerCategory | 'bodySkinMask', id: string): string {
  const template = PATHS[category];
  if (!template) throw new Error(`No manifest path template for "${category}"`);
  return `${ASSET_BASE}/${template.replace('assets/', '').replace('{id}', id)}`;
}

// ---------------------------------------------------------------------------
// Appearance schema (v2). Colours are stored as PALETTE IDS, never hex, so a
// palette can be re-tuned without rewriting saves.
// ---------------------------------------------------------------------------
export interface CharacterAppearanceV2 {
  version: 2;
  body: string; hair: string; top: string; bottom: string; shoes: string;
  outerwear: string | null; headwear: string | null; accessory: string | null; facial: string | null;
  skinColor: string; hairColor: string; topColor: string; bottomColor: string; outerwearColor: string;
}

/** Required by the manifest's compatibility block: a character is never bare. */
export const REQUIRED_CATEGORIES: LayerCategory[] = ['body', 'top', 'bottom', 'shoes'];
export const OPTIONAL_CATEGORIES: LayerCategory[] = ['outerwear', 'headwear', 'accessory', 'facial'];

export const DEFAULT_APPEARANCE_V2: CharacterAppearanceV2 = {
  version: 2,
  body: 'body_average_a', hair: 'hair_side_part', top: 'top_crew_tee',
  bottom: 'bottom_straight_jeans', shoes: 'shoes_low_trainers',
  outerwear: null, headwear: null, accessory: null, facial: null,
  skinColor: 'light', hairColor: 'espresso', topColor: 'coral',
  bottomColor: 'denim', outerwearColor: 'charcoal',
};

/** Which palette drives each colour field. */
export const COLOR_FIELDS: { field: keyof CharacterAppearanceV2; kind: ColorKind; label: string }[] = [
  { field: 'skinColor', kind: 'skin', label: 'Skin' },
  { field: 'hairColor', kind: 'hair', label: 'Hair' },
  { field: 'topColor', kind: 'fabric', label: 'Top' },
  { field: 'bottomColor', kind: 'fabric', label: 'Bottom' },
  { field: 'outerwearColor', kind: 'fabric', label: 'Outerwear' },
];

export function isValidAsset(category: LayerCategory, id: string | null): boolean {
  if (id === null) return OPTIONAL_CATEGORIES.includes(category);
  return PACK_IDS[category].includes(id);
}
export function isValidColor(kind: ColorKind, id: string): boolean {
  return PALETTES[kind].some(c => c.id === id);
}
/** Palette ID → hex. Falls back to the first palette entry so a bad ID never renders null. */
export function colorHex(kind: ColorKind, id: string): string {
  const found = PALETTES[kind].find(c => c.id === id);
  return (found || PALETTES[kind][0]).value;
}

// ---------------------------------------------------------------------------
// Compatibility.
//
// The manifest declares the RULES but not the pairings: `scope.notIncluded` explicitly
// lists "automatic occlusion masks for every hair-and-hat pairing". So the two structural
// rules below come from the manifest, and the hat/hair conflict table is authored HERE —
// it is a game-side judgement about which silhouettes clip, not pack data.
// ---------------------------------------------------------------------------

/** Manifest: `hoodUpHidesHair`. Hair is not drawn at all under a raised hood. */
export const HAIR_HIDING_HEADWEAR = ['hat_hood_up'];

/** Voluminous or tall hair that a close-fitting hat would visibly pass through. */
const TALL_HAIR = [
  'hair_afro', 'hair_mohawk', 'hair_high_bun', 'hair_box_braids', 'hair_locs', 'hair_tight_curls',
];
/** Headwear that sits tight to the skull and therefore conflicts with the above. */
const CLOSE_FITTING_HEADWEAR = [
  'hat_beanie', 'hat_flat_cap', 'hat_baseball', 'hat_backwards_cap', 'hat_bucket',
  'hat_hard_hat', 'hat_trapper', 'hat_newsboy', 'hat_beret', 'hat_fedora', 'hat_sun',
];

export function hidesHair(headwear: string | null): boolean {
  return !!headwear && HAIR_HIDING_HEADWEAR.includes(headwear);
}

/** True when this hat cannot sit correctly on this hairstyle. */
export function headwearConflictsWithHair(headwear: string | null, hair: string): boolean {
  if (!headwear) return false;
  if (hidesHair(headwear)) return false;          // a hood covers everything — never a clash
  return CLOSE_FITTING_HEADWEAR.includes(headwear) && TALL_HAIR.includes(hair);
}

export interface CompatibilityNote { field: keyof CharacterAppearanceV2; message: string }

/**
 * Force an appearance into a renderable state and explain every change.
 * Callers surface `notes` in the UI so a suppressed layer is never silently dropped.
 */
export function resolveCompatibility(
  appearance: CharacterAppearanceV2,
): { appearance: CharacterAppearanceV2; notes: CompatibilityNote[] } {
  const next = { ...appearance };
  const notes: CompatibilityNote[] = [];

  for (const category of REQUIRED_CATEGORIES) {
    const key = category as keyof CharacterAppearanceV2;
    if (!isValidAsset(category, next[key] as string)) {
      (next as any)[key] = DEFAULT_APPEARANCE_V2[key];
      notes.push({ field: key, message: `${category} was missing — restored the default.` });
    }
  }
  for (const category of OPTIONAL_CATEGORIES) {
    const key = category as keyof CharacterAppearanceV2;
    if (next[key] !== null && !isValidAsset(category, next[key] as string)) {
      (next as any)[key] = null;
      notes.push({ field: key, message: `That ${category} isn't installed — removed it.` });
    }
  }
  for (const { field, kind } of COLOR_FIELDS) {
    if (!isValidColor(kind, next[field] as string)) {
      (next as any)[field] = DEFAULT_APPEARANCE_V2[field];
    }
  }
  if (headwearConflictsWithHair(next.headwear, next.hair)) {
    notes.push({ field: 'headwear', message: `${labelFor(next.headwear!)} won't sit over ${labelFor(next.hair)} — hat removed.` });
    next.headwear = null;
  }
  if (hidesHair(next.headwear)) {
    notes.push({ field: 'hair', message: 'Hood up — hair is tucked away underneath.' });
  }
  return { appearance: next, notes };
}

/** Human label for an asset ID: `hat_flat_cap` → `Flat Cap`. */
export function labelFor(id: string): string {
  return id
    .replace(/^(body|hair|top|bottom|shoes|outer|hat|acc|face)_/, '')
    .split('_').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

/** Options a category can offer given the rest of the appearance (invalid ones excluded). */
export function availableOptions(category: LayerCategory, appearance: CharacterAppearanceV2): (string | null)[] {
  const ids: (string | null)[] = [...PACK_IDS[category]];
  if (OPTIONAL_CATEGORIES.includes(category)) ids.unshift(null);
  if (category === 'headwear') return ids.filter(id => !headwearConflictsWithHair(id as string, appearance.hair));
  if (category === 'hair') return ids.filter(id => !headwearConflictsWithHair(appearance.headwear, id as string));
  return ids;
}

// ---------------------------------------------------------------------------
// Presets + randomisation
// ---------------------------------------------------------------------------
export interface CharacterPreset extends Omit<CharacterAppearanceV2, 'version'> { id: string; label: string }
export const PRESETS: CharacterPreset[] = presetData as CharacterPreset[];

export function applyPreset(id: string): CharacterAppearanceV2 {
  const preset = PRESETS.find(p => p.id === id) || (PRESETS[0] as CharacterPreset);
  const { id: _id, label: _label, ...rest } = preset;
  return resolveCompatibility({ ...DEFAULT_APPEARANCE_V2, ...rest, version: 2 }).appearance;
}

/**
 * A random but always-valid appearance. Optional layers appear at a sensible rate rather
 * than 50/50, so randomised founders don't all arrive in a hat, coat and sunglasses.
 */
export function randomAppearanceV2(rand: () => number = Math.random): CharacterAppearanceV2 {
  const pick = <T,>(list: T[]): T => list[Math.floor(rand() * list.length)];
  const maybe = <T,>(list: T[], chance: number): T | null => (rand() < chance ? pick(list) : null);

  const hair = pick(PACK_IDS.hair);
  const base: CharacterAppearanceV2 = {
    version: 2,
    body: pick(PACK_IDS.body),
    hair,
    top: pick(PACK_IDS.top),
    bottom: pick(PACK_IDS.bottom),
    shoes: pick(PACK_IDS.shoes),
    outerwear: maybe(PACK_IDS.outerwear, 0.45),
    // Only offer hats this hairstyle can actually wear — never generate a clash.
    headwear: maybe(PACK_IDS.headwear.filter(h => !headwearConflictsWithHair(h, hair)), 0.4),
    accessory: maybe(PACK_IDS.accessory, 0.5),
    facial: maybe(PACK_IDS.facial, 0.45),
    skinColor: pick(PALETTES.skin).id,
    hairColor: pick(PALETTES.hair).id,
    topColor: pick(PALETTES.fabric).id,
    bottomColor: pick(PALETTES.fabric).id,
    outerwearColor: pick(PALETTES.fabric).id,
  };
  return resolveCompatibility(base).appearance;
}

// ---------------------------------------------------------------------------
// ANIMATION PACK v2 — INTEGRATION POINT
//
// v1 is front-facing idle only (`manifest.scope.includedDirections === ['front']`). The
// game's procedural overworld character is therefore UNCHANGED by this module; see
// docs/character-creator.md.
//
// When v2 lands, every frame keeps this frame box, feet anchor and RENDER_ORDER. The only
// change needed here is a frame coordinate on the asset path:
//
//   assetPath(category, id)                    // v1 — one idle image per layer
//   assetFramePath(category, id, state, frame) // v2 — same layer, per animation frame
//
// and a state selector separate from appearance, e.g.
//   interface CharacterAnimationState { state: 'idle_front' | 'walk_down' | …; frame: number }
//
// Appearance selection (this file) and animation state (v2) stay separate on purpose:
// nothing in CharacterAppearanceV2 needs to change to support animation.
// ---------------------------------------------------------------------------
export const ANIMATION_V2_CONTRACT = {
  frame: CHARACTER_FRAME,
  renderOrder: RENDER_ORDER,
  includedDirections: manifest.scope.includedDirections,
  includedAnimationStates: manifest.scope.includedAnimationStates,
  notIncluded: manifest.scope.notIncluded,
} as const;

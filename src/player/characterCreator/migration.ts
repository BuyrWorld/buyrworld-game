// Legacy appearance → CharacterAppearanceV2. Based on the pack's appearance-migration.ts,
// extended in two ways the pack's version could not know about:
//
//  1. The pack maps legacy colours straight through as hex. This game stores PALETTE IDS,
//     so every legacy hex is snapped to its nearest palette entry (perceptual, in Lab).
//  2. Legacy `hairStyle` is an index into the OLD 8-entry style list, which does not line
//     up with the new 16 hairstyles; the mapping below is by name, not by index.
//
// The rule that matters: a missing or unrecognised cosmetic must never invalidate a save.
// Every unknown value falls back, and nothing outside `appearance` is read or written.
import {
  DEFAULT_APPEARANCE_V2, PALETTES, resolveCompatibility,
  type CharacterAppearanceV2, type ColorKind,
} from './characterPack.ts';

export interface LegacyAppearance {
  gender?: 'male' | 'female';
  skin?: string; hair?: string; shirt?: string; trousers?: string;
  hairStyle?: number; facialHair?: string; jacket?: string; shoes?: string;
  accessory?: string; hat?: string; hatColor?: string; eyeColor?: string; scarfColor?: string;
}

/** Old HAIR_STYLE_LABELS order (customisation.ts) → nearest new pack hairstyle. */
const LEGACY_HAIR_STYLE = [
  'hair_shoulder_straight',  // 0 Straight
  'hair_long_wavy',          // 1 Wavy
  'hair_tight_curls',        // 2 Curly
  'hair_high_bun',           // 3 Bun
  'hair_ponytail',           // 4 Ponytail
  'hair_short_crop',         // 5 Short Crop
  'hair_asymmetric_sweep',   // 6 Side Sweep
  'hair_afro',               // 7 Afro
];
const LEGACY_FACIAL: Record<string, string | null> = {
  none: null, stubble: 'face_stubble', short: 'face_short_beard', full: 'face_full_beard',
};
const LEGACY_ACCESSORY: Record<string, string | null> = {
  none: null, glasses: 'acc_square_glasses', earrings: 'acc_stud_earrings', scarf: 'acc_scarf',
};
const LEGACY_HAT: Record<string, string | null> = {
  none: null, flat_cap: 'hat_flat_cap', beanie: 'hat_beanie', sun_hat: 'hat_sun',
};

function hexToRgb(value: string): [number, number, number] {
  const hex = value.replace('#', '').padEnd(6, '0').slice(0, 6);
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}
function rgbToLab([r, g, b]: [number, number, number]): [number, number, number] {
  const f = (v: number) => { v /= 255; return v > 0.04045 ? Math.pow((v + 0.055) / 1.055, 2.4) : v / 12.92; };
  const [R, G, B] = [f(r), f(g), f(b)];
  const X = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const Y = (R * 0.2126 + G * 0.7152 + B * 0.0722);
  const Z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const k = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  return [116 * k(Y) - 16, 500 * (k(X) - k(Y)), 200 * (k(Y) - k(Z))];
}

/** Nearest palette ID to an arbitrary hex, so legacy colours survive as IDs. */
export function nearestColorId(kind: ColorKind, hex: string | undefined, fallback: string): string {
  if (!hex || !/^#?[0-9a-f]{6}$/i.test(hex.replace('#', '').padEnd(6, '0').slice(0, 6))) return fallback;
  const target = rgbToLab(hexToRgb(hex));
  let bestId = fallback, bestDistance = Infinity;
  for (const entry of PALETTES[kind]) {
    const candidate = rgbToLab(hexToRgb(entry.value));
    const distance = (target[0] - candidate[0]) ** 2 + (target[1] - candidate[1]) ** 2 + (target[2] - candidate[2]) ** 2;
    if (distance < bestDistance) { bestDistance = distance; bestId = entry.id; }
  }
  return bestId;
}

export function migrateLegacyAppearance(legacy?: LegacyAppearance | null): CharacterAppearanceV2 {
  if (!legacy || typeof legacy !== 'object') return { ...DEFAULT_APPEARANCE_V2 };

  const styleIndex = Number(legacy.hairStyle);
  const migrated: CharacterAppearanceV2 = {
    ...DEFAULT_APPEARANCE_V2,
    // Body choice is not a gender lock (manifest `bodyChoiceIsNotAGenderLock`); the legacy
    // flag only picks a starting silhouette, and the player can change it freely.
    body: legacy.gender === 'female' ? 'body_average_b' : 'body_average_a',
    hair: LEGACY_HAIR_STYLE[Number.isFinite(styleIndex) ? styleIndex : 0] || DEFAULT_APPEARANCE_V2.hair,
    facial: LEGACY_FACIAL[legacy.facialHair || 'none'] ?? null,
    accessory: LEGACY_ACCESSORY[legacy.accessory || 'none'] ?? null,
    headwear: LEGACY_HAT[legacy.hat || 'none'] ?? null,
    // The legacy save records a jacket COLOUR, not a jacket style; an empty string means
    // "no jacket". Anything else becomes a bomber in the nearest matching colour.
    outerwear: legacy.jacket ? 'outer_bomber' : null,
    skinColor: nearestColorId('skin', legacy.skin, DEFAULT_APPEARANCE_V2.skinColor),
    hairColor: nearestColorId('hair', legacy.hair, DEFAULT_APPEARANCE_V2.hairColor),
    topColor: nearestColorId('fabric', legacy.shirt, DEFAULT_APPEARANCE_V2.topColor),
    bottomColor: nearestColorId('fabric', legacy.trousers, DEFAULT_APPEARANCE_V2.bottomColor),
    outerwearColor: nearestColorId('fabric', legacy.jacket, DEFAULT_APPEARANCE_V2.outerwearColor),
  };
  return resolveCompatibility(migrated).appearance;
}

/**
 * The single entry point save-loading uses. Accepts anything a save might hold —
 * a v2 record, a legacy record, or junk — and always returns something renderable.
 */
export function loadAppearance(stored: any): CharacterAppearanceV2 {
  if (stored && typeof stored === 'object' && stored.version === 2) {
    // Validate every ID against the installed pack: a cosmetic removed from a later pack
    // must degrade to a default rather than crash or render a missing layer.
    return resolveCompatibility({ ...DEFAULT_APPEARANCE_V2, ...stored, version: 2 }).appearance;
  }
  return migrateLegacyAppearance(stored as LegacyAppearance);
}

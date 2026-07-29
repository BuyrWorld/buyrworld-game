// 8-bit character renderer for the Character Creator.
//
// WHY THIS EXISTS
// The creator used to preview the pack's painted 2.5D art while the game itself draws the
// player and every NPC with `drawPerson` — a procedural pixel character. Choices were then
// squashed onto the legacy fields by `_ccSyncLegacy`, collapsing 16 hairstyles into 8, 16
// beards into 3 and 16 hats into 3. So the creator showed a character the game never
// rendered, in a style the game does not use. This draws the real thing instead.
//
// It deliberately reuses `drawPerson`'s coordinate space and proportions — head 10x10 at
// y-16, torso 14 wide at y-6, legs to y+10 — so the creator and the world are the same
// character, and so this can later back the world renderer too. Front view only: the pack
// manifest declares `frame.direction: 'front'`, and the creator never shows another angle.
//
// Shapes are DATA, not code: every option is a list of rects tagged with a palette role.
// That keeps 130-odd options readable, lets a test assert that every pack ID has a shape,
// and makes tweaking a hairstyle a one-line edit rather than surgery on a draw function.
import { colorHex, PACK_IDS, type CharacterAppearanceV2 } from './characterPack.ts';

/** Which colour a rect takes. Resolved per-appearance at draw time. */
export type Role =
  | 'skin' | 'hair' | 'top' | 'bottom' | 'outer' | 'shoe' | 'hat'
  | 'dark' | 'metal' | 'white' | 'lip' | 'blush' | 'shade' | 'light' | 'bshade' | 'blight';

/** x, y, width, height, role. Coordinates are in drawPerson's local units. */
export type Rect = readonly [number, number, number, number, Role];

const FIXED: Partial<Record<Role, string>> = {
  dark: '#2a2028', metal: '#e8c040', white: '#f2f0f8',
  lip: '#c8455c', blush: '#e08a8a',
};

// ---------------------------------------------------------------------------
// Bodies — the silhouette the garments are drawn onto.
// Only the torso half-width and leg spread change; the head stays constant so
// hats and hair never need per-body variants.
// ---------------------------------------------------------------------------
// The three OFFERED builds are spread wide enough to be unmistakable — Underweight 5,
// Average 7, Chunky 10 half-widths. The rest stay mapped because presets and old saves may
// still wear them; they simply are not offered.
const BODY_BUILD: Record<string, { torso: number; leg: number }> = {
  body_slim_b:       { torso: 5, leg: 3 },     // Underweight
  body_average_a:    { torso: 7, leg: 4 },     // Average
  body_broad_deep_a: { torso: 10, leg: 6 },    // Chunky
  body_average_b:    { torso: 7, leg: 4 },
  body_athletic_a:   { torso: 8, leg: 4 },
  body_athletic_b:   { torso: 7, leg: 4 },
  body_broad_a:      { torso: 9, leg: 5 },
  body_broad_b:      { torso: 9, leg: 5 },
};
const DEFAULT_BUILD = { torso: 7, leg: 4 };
export function buildFor(body: string) { return BODY_BUILD[body] || DEFAULT_BUILD; }

// ---------------------------------------------------------------------------
// Hair. The cap sits on the skull at y-19..-14; anything above is volume, and
// anything below y-14 falls past the ears.
// ---------------------------------------------------------------------------
export const HAIR_SHAPES: Record<string, Rect[]> = {
  hair_buzz: [[-5, -18, 10, 3, 'hair']],
  hair_short_crop: [[-5, -19, 10, 4, 'hair'], [-6, -16, 1, 3, 'hair'], [5, -16, 1, 3, 'hair']],
  hair_side_part: [[-6, -19, 12, 4, 'hair'], [-7, -17, 4, 3, 'hair'], [4, -17, 3, 2, 'hair']],
  hair_textured_quiff: [[-6, -19, 12, 4, 'hair'], [-4, -22, 8, 4, 'hair'], [-6, -16, 1, 2, 'hair'], [5, -16, 1, 2, 'hair']],
  hair_undercut: [[-4, -21, 8, 3, 'hair'], [-5, -18, 10, 3, 'hair']],
  hair_bob: [[-7, -20, 14, 5, 'hair'], [-8, -16, 2, 7, 'hair'], [6, -16, 2, 7, 'hair']],
  hair_shoulder_straight: [[-7, -20, 14, 5, 'hair'], [-8, -16, 3, 12, 'hair'], [5, -16, 3, 12, 'hair']],
  hair_long_wavy: [[-7, -21, 14, 6, 'hair'], [-9, -17, 3, 13, 'hair'], [6, -17, 3, 13, 'hair'], [-8, -15, 2, 8, 'hair'], [6, -15, 2, 8, 'hair']],
  hair_tight_curls: [[-7, -22, 14, 7, 'hair'], [-8, -18, 3, 7, 'hair'], [5, -18, 3, 7, 'hair']],
  hair_afro: [[-9, -24, 18, 9, 'hair'], [-10, -19, 3, 7, 'hair'], [7, -19, 3, 7, 'hair']],
  hair_box_braids: [[-7, -20, 14, 5, 'hair'], [-8, -16, 2, 13, 'hair'], [-4, -15, 2, 12, 'hair'], [2, -15, 2, 12, 'hair'], [6, -16, 2, 13, 'hair']],
  hair_locs: [[-7, -20, 14, 5, 'hair'], [-8, -16, 3, 14, 'hair'], [-2, -15, 2, 10, 'hair'], [5, -16, 3, 14, 'hair']],
  hair_high_bun: [[-6, -19, 12, 4, 'hair'], [-3, -24, 6, 5, 'hair'], [-6, -16, 1, 3, 'hair'], [5, -16, 1, 3, 'hair']],
  hair_ponytail: [[-6, -19, 12, 4, 'hair'], [6, -18, 3, 14, 'hair'], [-6, -16, 1, 3, 'hair']],
  hair_mohawk: [[-2, -25, 4, 9, 'hair'], [-5, -18, 10, 1, 'hair']],
  hair_asymmetric_sweep: [[-7, -20, 13, 5, 'hair'], [-8, -16, 3, 11, 'hair'], [4, -17, 2, 3, 'hair']],
};

// ---------------------------------------------------------------------------
// Facial. Beards hang off the jaw at y-9; make-up and marks sit on the face.
// ---------------------------------------------------------------------------
// Beards hug the jaw rather than boxing it in. The first cut drew them as slabs 4-5px deep
// across a 10px-wide head, which read as a bib rather than facial hair — they are outlines
// and edges now, one or two pixels thick, with the chin left visible.
export const FACIAL_SHAPES: Record<string, Rect[]> = {
  face_stubble: [[-3, -8, 2, 1, 'hair'], [0, -8, 2, 1, 'hair'], [2, -8, 2, 1, 'hair'], [-4, -10, 1, 2, 'hair'], [4, -10, 1, 2, 'hair']],
  // The head occupies x -5..4 and y -16..-7, with the eyes on row -12/-11, the mouth on -8
  // and the chin on -7. Anything at x=5 is off the side of the face — which is where the
  // full beard, chinstrap and long beard used to put their right edge — and a moustache
  // belongs on row -9, immediately above the mouth, not up at -10 under the eyes.
  // A beard must be ONE connected shape: sides running down the cheeks that MEET a jaw band
  // spanning the full width of the face. The sides sat at x=-5 and x=4 while the band spanned
  // only -4..3, so the two never touched and rendered as detached sideburns with a separate
  // smudge on the chin. Every band below is the full -5..4 for that reason.
  face_moustache: [[-2, -9, 5, 1, 'hair']],
  // Moustache above the mouth, chin patch below it — filling row -8 as well swallowed the
  // mouth and left a featureless dark block.
  face_goatee: [[-2, -9, 5, 1, 'hair'], [-2, -7, 5, 2, 'hair']],
  face_short_beard: [[-5, -9, 1, 2, 'hair'], [4, -9, 1, 2, 'hair'], [-5, -7, 10, 1, 'hair'], [-2, -9, 5, 1, 'hair']],
  face_full_beard: [[-5, -11, 1, 4, 'hair'], [4, -11, 1, 4, 'hair'], [-5, -7, 10, 2, 'hair'], [-2, -9, 5, 1, 'hair']],
  face_boxed_beard: [[-5, -10, 1, 3, 'hair'], [4, -10, 1, 3, 'hair'], [-5, -7, 10, 2, 'hair'], [-2, -9, 5, 1, 'hair']],
  face_chinstrap: [[-5, -11, 1, 4, 'hair'], [4, -11, 1, 4, 'hair'], [-5, -7, 10, 1, 'hair']],
  face_long_beard: [[-5, -11, 1, 4, 'hair'], [4, -11, 1, 4, 'hair'], [-5, -7, 10, 2, 'hair'], [-3, -5, 7, 2, 'hair'], [-2, -9, 5, 1, 'hair']],
  face_freckles: [[-3, -11, 1, 1, 'shade'], [-1, -10, 1, 1, 'shade'], [2, -11, 1, 1, 'shade'], [3, -10, 1, 1, 'shade']],
  face_cheek_scar: [[3, -12, 1, 3, 'shade']],
  face_brow_scar: [[-4, -14, 1, 3, 'shade']],
  face_subtle_eyeliner: [[-4, -12, 3, 1, 'dark'], [2, -12, 3, 1, 'dark']],
  face_bold_eyeliner: [[-4, -12, 4, 1, 'dark'], [1, -12, 4, 1, 'dark'], [-5, -13, 1, 1, 'dark'], [4, -13, 1, 1, 'dark']],
  face_lipstick: [[-2, -8, 4, 1, 'lip']],
  face_blush: [[-4, -10, 2, 1, 'blush'], [3, -10, 2, 1, 'blush']],
  face_beauty_mark: [[3, -10, 1, 1, 'dark']],
};

// ---------------------------------------------------------------------------
// Headwear. `hood_up` also hides hair — the manifest rule the compositor honours.
// ---------------------------------------------------------------------------
export const HEADWEAR_SHAPES: Record<string, Rect[]> = {
  hat_beanie: [[-6, -23, 12, 7, 'hat'], [-7, -17, 14, 2, 'hat']],
  hat_flat_cap: [[-5, -23, 10, 4, 'hat'], [-8, -20, 16, 2, 'hat']],
  hat_baseball: [[-5, -23, 10, 5, 'hat'], [-6, -19, 12, 2, 'hat'], [-11, -19, 6, 2, 'hat']],
  hat_bucket: [[-5, -23, 10, 5, 'hat'], [-9, -19, 18, 3, 'hat']],
  hat_sun: [[-5, -23, 10, 5, 'hat'], [-12, -19, 24, 2, 'hat']],
  hat_fedora: [[-5, -24, 10, 5, 'hat'], [-6, -21, 12, 2, 'dark'], [-10, -19, 20, 2, 'hat']],
  hat_hard_hat: [[-6, -23, 12, 6, 'hat'], [-8, -18, 16, 2, 'hat'], [-1, -24, 2, 6, 'light']],
  hat_bandana: [[-6, -20, 12, 4, 'hat'], [6, -18, 3, 5, 'hat']],
  hat_headband: [[-6, -18, 12, 2, 'hat']],
  hat_visor: [[-6, -19, 12, 2, 'hat'], [-11, -19, 6, 2, 'hat']],
  hat_backwards_cap: [[-5, -23, 10, 5, 'hat'], [-6, -19, 12, 2, 'hat'], [5, -19, 6, 2, 'hat']],
  hat_trapper: [[-6, -23, 12, 6, 'hat'], [-8, -18, 3, 6, 'light'], [5, -18, 3, 6, 'light'], [-7, -18, 14, 2, 'light']],
  hat_beret: [[-6, -22, 12, 4, 'hat'], [4, -23, 3, 2, 'hat']],
  hat_newsboy: [[-6, -23, 12, 5, 'hat'], [-8, -19, 15, 2, 'hat']],
  hat_club_visor: [[-6, -19, 12, 2, 'metal'], [-11, -19, 6, 2, 'metal']],
  hat_hood_up: [[-8, -22, 16, 9, 'hat'], [-9, -14, 3, 7, 'hat'], [6, -14, 3, 7, 'hat'], [-5, -16, 10, 8, 'skin']],
};

// ---------------------------------------------------------------------------
// Tops. Drawn over the torso; `sleeve` length varies by garment.
// A top is [bodyRects, sleeveLength] — sleeves are generated from the build so
// they always meet the shoulder whatever the body width.
// ---------------------------------------------------------------------------
// `inset` narrows the garment from the body's own half-width, so a broad character's top is
// broad and its sleeves still meet the shoulder. Fixed-width rects left the arms floating
// several pixels clear of the torso on the broad builds. `detail` is drawn over the body and
// is what actually tells the garments apart at a glance — a plain rectangle in a different
// colour does not read as a different shirt.
export const TOP_SHAPES: Record<string, {
  height: number; sleeve: number; inset?: number; base?: Role; detail?: Rect[];
}> = {
  // A crew tee is plain — its neckline rect read as a red gash across the chest at preview
  // size. Short sleeves and no collar are what distinguish it.
  top_crew_tee: { height: 10, sleeve: 4 },
  top_polo: { height: 10, sleeve: 4, detail: [[-3, -6, 6, 2, 'white'], [-1, -5, 1, 3, 'shade']] },
  top_henley: { height: 10, sleeve: 5, detail: [[-1, -6, 1, 4, 'shade'], [1, -5, 1, 1, 'white'], [1, -3, 1, 1, 'white']] },
  top_sweatshirt: { height: 10, sleeve: 8, detail: [[-3, -6, 6, 1, 'shade'], [-6, 2, 12, 2, 'shade']] },
  top_hoodie: { height: 10, sleeve: 8, detail: [[-5, -8, 10, 3, 'shade'], [-1, -5, 2, 5, 'light']] },
  top_button_up: { height: 10, sleeve: 8, detail: [[-4, -6, 8, 2, 'white'], [0, -5, 1, 9, 'shade'], [-2, -3, 1, 1, 'white'], [-2, 0, 1, 1, 'white']] },
  top_checked_overshirt: { height: 10, sleeve: 8, detail: [[-6, -4, 12, 1, 'shade'], [-6, -1, 12, 1, 'shade'], [-3, -6, 1, 10, 'shade'], [2, -6, 1, 10, 'shade']] },
  top_turtleneck: { height: 10, sleeve: 8, detail: [[-3, -9, 6, 3, 'top'], [-3, -9, 6, 1, 'shade']] },
  top_crop_tee: { height: 6, sleeve: 4 },
  top_blouse: { height: 10, sleeve: 6, detail: [[-4, -6, 8, 2, 'white'], [-4, -4, 2, 1, 'light'], [2, -4, 2, 1, 'light']] },
  top_athletic_tank: { height: 10, sleeve: 0, inset: 2, detail: [[-3, -6, 6, 1, 'shade']] },
  top_sports_jersey: { height: 10, sleeve: 3, detail: [[-2, -3, 4, 4, 'white'], [-5, -6, 2, 2, 'white'], [3, -6, 2, 2, 'white']] },
  top_work_shirt: { height: 10, sleeve: 8, detail: [[-5, -6, 10, 2, 'shade'], [-4, -2, 3, 2, 'shade'], [1, -2, 3, 2, 'shade']] },
  top_waistcoat: { height: 10, sleeve: 0, detail: [[-1, -6, 2, 10, 'white'], [-4, -6, 3, 4, 'shade'], [1, -6, 3, 4, 'shade']] },
  top_metallic_club: { height: 10, sleeve: 2, base: 'metal', detail: [[-4, -4, 8, 1, 'white'], [-4, 0, 8, 1, 'white']] },
  top_roll_sleeve: { height: 10, sleeve: 5, detail: [[-6, -1, 2, 2, 'light'], [4, -1, 2, 2, 'light'], [-2, -6, 4, 1, 'shade']] },
};

// ---------------------------------------------------------------------------
// Bottoms. Trousers draw two legs; skirts and shorts replace them with a block.
// `legLength` is where the garment ends so shoes can sit under it.
// ---------------------------------------------------------------------------
// `detail` is what separates one pair of trousers from another. Flare and length alone gave
// five indistinguishable cells — a leg is four pixels wide, so a one-pixel difference in flare
// is not a choice anyone can see. Pockets, cuffs and a crease are.
//
// Detail rects are in LEG-LOCAL space and painted once per leg, mirrored, because the leg
// width follows the build (3px on Underweight, 6px on Chunky) and a fixed x would miss the
// leg entirely on the narrow ones. x >= 0 counts columns in from the leg's INNER edge;
// x < 0 places the rect against the OUTER edge, with -1 flush to it. y stays in world units.
export const BOTTOM_SHAPES: Record<string, { skirt?: Rect[]; legLength: number; flare?: number; detail?: Rect[] }> = {
  bottom_straight_jeans: { legLength: 8, detail: [[-1, 2, 1, 6, 'bshade']] },              // side seam
  bottom_slim_trousers: { legLength: 8, flare: -1 },                                      // plain and narrow
  bottom_relaxed_chinos: { legLength: 8, flare: 1, detail: [[-1, 3, 2, 1, 'bshade']] },    // slash pocket
  bottom_cargo_trousers: { legLength: 8, flare: 1, detail: [[-1, 5, 2, 3, 'bshade']] },    // thigh pocket
  bottom_joggers: { legLength: 7, flare: 1, detail: [[0, 7, 9, 2, 'bshade']] },            // elasticated cuff
  bottom_work_trousers: { legLength: 8, flare: 1, detail: [[0, 5, 9, 1, 'blight'], [0, 7, 9, 1, 'blight']] },  // hi-vis bands
  bottom_formal_trousers: { legLength: 8, detail: [[1, 2, 1, 8, 'blight']] },              // pressed crease
  bottom_casual_shorts: { legLength: 4, detail: [[0, 5, 9, 1, 'bshade']] },                // turn-up hem
  bottom_denim_shorts: { legLength: 3 },
  bottom_athletic_shorts: { legLength: 3, flare: 1, detail: [[-1, 2, 1, 3, 'blight']] },   // side stripe
  bottom_midi_skirt: { skirt: [[-7, 2, 14, 7, 'bottom']], legLength: 0 },
  bottom_pleated_skirt: { skirt: [[-7, 2, 14, 6, 'bottom'], [-2, 2, 1, 6, 'bshade'], [2, 2, 1, 6, 'bshade']], legLength: 0 },
  bottom_pencil_skirt: { skirt: [[-5, 2, 10, 7, 'bottom']], legLength: 0 },
  bottom_wide_leg: { legLength: 8, flare: 2 },
  bottom_club_leather: { legLength: 8, flare: -1 },
  bottom_cargo_skirt: { skirt: [[-6, 2, 12, 5, 'bottom'], [-6, 4, 2, 2, 'bshade'], [4, 4, 2, 2, 'bshade']], legLength: 0 },
};

// ---------------------------------------------------------------------------
// Shoes. Drawn at the ankle; `rise` lifts boots up the leg.
// ---------------------------------------------------------------------------
export const SHOE_SHAPES: Record<string, { rise: number; width: number; heel?: boolean }> = {
  shoes_low_trainers: { rise: 2, width: 5 },
  shoes_high_trainers: { rise: 3, width: 5 },
  shoes_lace_boots: { rise: 4, width: 5 },
  shoes_work_boots: { rise: 4, width: 6 },
  shoes_oxfords: { rise: 2, width: 5 },
  shoes_loafers: { rise: 2, width: 5 },
  shoes_heels: { rise: 2, width: 4, heel: true },
  shoes_ankle_boots: { rise: 3, width: 5 },
  shoes_platform_boots: { rise: 5, width: 6 },
  shoes_sandals: { rise: 1, width: 5 },
  shoes_hiking_boots: { rise: 4, width: 6 },
  shoes_safety: { rise: 3, width: 6 },
  shoes_skate: { rise: 2, width: 6 },
  shoes_smart_trainers: { rise: 2, width: 5 },
  shoes_dress_boots: { rise: 4, width: 5 },
  shoes_slippers: { rise: 1, width: 5 },
};

// ---------------------------------------------------------------------------
// Outerwear. Drawn over the top; open coats leave the top showing down the middle.
// ---------------------------------------------------------------------------
export const OUTER_SHAPES: Record<string, {
  height: number; sleeve: number; open?: boolean; base?: Role; detail?: Rect[];
}> = {
  outer_denim_jacket: { height: 8, sleeve: 8, open: true, detail: [[-6, -3, 12, 1, 'shade']] },
  outer_biker_jacket: { height: 8, sleeve: 8, open: true, detail: [[-4, -6, 3, 5, 'shade'], [1, -6, 3, 5, 'shade']] },
  outer_bomber: { height: 9, sleeve: 8, detail: [[-7, 1, 14, 2, 'shade']] },
  outer_puffer: { height: 10, sleeve: 9, detail: [[-8, -4, 16, 1, 'shade'], [-8, -1, 16, 1, 'shade'], [-8, 2, 16, 1, 'shade']] },
  outer_blazer: { height: 10, sleeve: 8, open: true, detail: [[-5, -6, 4, 6, 'shade'], [1, -6, 4, 6, 'shade']] },
  outer_trench: { height: 13, sleeve: 9, open: true, detail: [[-7, -1, 14, 1, 'shade']] },
  outer_hivis: { height: 9, sleeve: 4, detail: [[-8, -2, 16, 2, 'white'], [-8, 1, 16, 1, 'white']] },
  outer_utility_vest: { height: 9, sleeve: 0, open: true, detail: [[-6, -2, 3, 3, 'shade'], [3, -2, 3, 3, 'shade']] },
  outer_cardigan: { height: 11, sleeve: 8, open: true, detail: [[-2, -4, 1, 1, 'white'], [-2, 0, 1, 1, 'white']] },
  outer_lab_coat: { height: 13, sleeve: 8, open: true, base: 'white', detail: [[-6, 0, 3, 3, 'shade'], [3, 0, 3, 3, 'shade']] },
  outer_wool_coat: { height: 13, sleeve: 9, detail: [[-1, -6, 2, 13, 'shade']] },
  outer_cropped_club: { height: 6, sleeve: 5, open: true, detail: [[-7, -6, 14, 1, 'metal']] },
  outer_varsity: { height: 9, sleeve: 8, detail: [[-7, -6, 14, 1, 'white'], [-7, 1, 14, 1, 'white'], [-2, -4, 4, 4, 'white']] },
  outer_parka: { height: 12, sleeve: 9, detail: [[-6, -9, 12, 3, 'shade'], [-7, 3, 14, 1, 'shade']] },
  outer_zip_hoodie: { height: 10, sleeve: 8, detail: [[0, -6, 1, 10, 'shade'], [-5, -8, 10, 2, 'shade']] },
  outer_suit_jacket: { height: 11, sleeve: 8, open: true, detail: [[-5, -6, 4, 7, 'shade'], [1, -6, 4, 7, 'shade']] },
};

// ---------------------------------------------------------------------------
// Accessories. Small marks; several sit on the head, a couple on the body.
// ---------------------------------------------------------------------------
export const ACCESSORY_SHAPES: Record<string, Rect[]> = {
  acc_round_glasses: [[-4, -13, 3, 3, 'dark'], [1, -13, 3, 3, 'dark'], [-1, -12, 2, 1, 'dark']],
  acc_square_glasses: [[-5, -13, 4, 3, 'dark'], [1, -13, 4, 3, 'dark'], [-1, -12, 2, 1, 'dark']],
  acc_sunglasses: [[-5, -13, 4, 3, 'dark'], [1, -13, 4, 3, 'dark'], [-1, -12, 2, 1, 'dark']],
  acc_aviators: [[-5, -13, 4, 3, 'metal'], [1, -13, 4, 3, 'metal'], [-1, -12, 2, 1, 'metal']],
  acc_stud_earrings: [[-6, -11, 1, 1, 'metal'], [5, -11, 1, 1, 'metal']],
  acc_hoop_earrings: [[-6, -11, 1, 3, 'metal'], [5, -11, 1, 3, 'metal']],
  acc_pendant: [[-1, -5, 2, 2, 'metal']],
  acc_chain: [[-3, -6, 6, 1, 'metal']],
  acc_scarf: [[-6, -7, 12, 3, 'dark'], [-2, -4, 3, 5, 'dark']],
  acc_headphones: [[-7, -19, 2, 6, 'dark'], [5, -19, 2, 6, 'dark'], [-6, -21, 12, 2, 'dark']],
  acc_watch: [[-9, 1, 3, 1, 'metal']],
  acc_face_mask: [[-4, -11, 8, 5, 'white']],
  acc_nose_ring: [[0, -10, 1, 1, 'metal']],
  acc_brow_piercing: [[-4, -14, 1, 1, 'metal']],
  acc_crossbody_bag: [[-6, -5, 1, 8, 'dark'], [3, 1, 5, 4, 'dark']],
  acc_tie: [[-1, -6, 2, 2, 'dark'], [-2, -4, 4, 6, 'dark']],
};

/** Headwear that replaces the hair entirely (manifest `hoodUpHidesHair`). */
const HIDES_HAIR = new Set(['hat_hood_up']);

function palette(appearance: CharacterAppearanceV2): Record<Role, string> {
  return {
    skin: colorHex('skin', appearance.skinColor),
    hair: colorHex('hair', appearance.hairColor),
    top: colorHex('fabric', appearance.topColor),
    bottom: colorHex('fabric', appearance.bottomColor),
    outer: colorHex('fabric', appearance.outerwearColor),
    shoe: colorHex('fabric', appearance.shoesColor || 'black'),
    hat: colorHex('fabric', appearance.headwearColor || appearance.outerwearColor),
    dark: FIXED.dark!, metal: FIXED.metal!, white: FIXED.white!,
    lip: FIXED.lip!, blush: FIXED.blush!,
    // Derived tones, so garment detail reads without needing its own palette entry.
    // Split by garment: seams and pleats on a blue trouser were coming out red, because
    // both tones were mixed from the TOP colour whatever they were painted on.
    shade: shift(colorHex('fabric', appearance.topColor), -0.22),
    light: shift(colorHex('fabric', appearance.topColor), 0.18),
    bshade: shift(colorHex('fabric', appearance.bottomColor), -0.22),
    blight: shift(colorHex('fabric', appearance.bottomColor), 0.18),
  };
}

/** Lighten or darken a hex colour, for garment detail that must stay in family. */
function shift(hex: string, amount: number): string {
  const n = parseInt(hex.replace('#', ''), 16);
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const r = clamp(((n >> 16) & 255) + amount * 255);
  const g = clamp(((n >> 8) & 255) + amount * 255);
  const b = clamp((n & 255) + amount * 255);
  return `#${((r << 16) | (g << 8) | b).toString(16).padStart(6, '0')}`;
}

function paint(ctx: CanvasRenderingContext2D, rects: readonly Rect[], colours: Record<Role, string>): void {
  for (const [x, y, w, h, role] of rects) {
    ctx.fillStyle = colours[role] || colours.skin;
    ctx.fillRect(x, y, w, h);
  }
}

/**
 * Paints a bottom's `detail` rects onto both legs, mirrored. See BOTTOM_SHAPES for the
 * local coordinate rule. `legW` is the drawn leg width and `legH` its length; both clamp
 * the detail so a wide band on a narrow build cannot spill off the leg or past the hem.
 */
function paintLegDetail(
  ctx: CanvasRenderingContext2D, rects: readonly Rect[],
  colours: Record<Role, string>, legW: number, legH: number,
): void {
  for (const [x, y, w, h, role] of rects) {
    const rw = Math.min(w, legW);
    const inner = x >= 0 ? Math.min(x, legW - rw) : legW + x + 1 - rw;
    const rh = Math.min(h, 2 + legH - y);
    if (rw <= 0 || rh <= 0) continue;
    ctx.fillStyle = colours[role] || colours.skin;
    ctx.fillRect(1 + inner, y, rw, rh);                    // right leg
    ctx.fillRect(-1 - inner - rw, y, rw, rh);              // left leg, mirrored
  }
}

/**
 * Draw the character into the current transform, in local units: the head occupies
 * y-16..-6, the torso y-6..+4 and the feet land on y+10. Caller sets position and scale.
 */
export interface PixelPose {
  /** Seconds. Drives the idle breath and the walk cycle. */
  t?: number;
  moving?: boolean;
}

export function drawPixelCharacter(
  ctx: CanvasRenderingContext2D, appearance: CharacterAppearanceV2, pose: PixelPose = {},
): void {
  const c = palette(appearance);
  const build = buildFor(appearance.body);
  const T = build.torso, L = build.leg;
  const t = pose.t || 0;

  // A still character reads as a mannequin. The idle breath is deliberately sub-pixel at
  // world scale and only becomes visible in the creator's large preview, which is exactly
  // where a motionless figure looks dead.
  const breath = pose.moving ? 0 : Math.round(Math.sin(t * 2) * 0.5 - 0.5) * 0.5;
  const legSwing = pose.moving ? Math.sin(t * 10) * 2 : 0;
  const armSwing = pose.moving ? Math.sin(t * 10 + Math.PI) * 2 : 0;

  const bottom = BOTTOM_SHAPES[appearance.bottom] || BOTTOM_SHAPES.bottom_straight_jeans;
  const top = TOP_SHAPES[appearance.top] || TOP_SHAPES.top_crew_tee;
  const shoe = SHOE_SHAPES[appearance.shoes] || SHOE_SHAPES.shoes_low_trainers;
  const outer = appearance.outerwear ? OUTER_SHAPES[appearance.outerwear] : null;

  // ---- legs / skirt -------------------------------------------------------
  ctx.fillStyle = c.skin;
  ctx.fillRect(-L - 1, 2, L, 8);                       // bare legs, so shorts and skirts work
  ctx.fillRect(1, 2, L, 8);
  if (bottom.skirt) {
    paint(ctx, bottom.skirt, c);
  } else {
    const flare = bottom.flare || 0;
    ctx.fillStyle = c.bottom;
    ctx.fillRect(-L - 1 - flare, 2, L + flare, bottom.legLength + legSwing * 0.4);
    ctx.fillRect(1, 2, L + flare, bottom.legLength - legSwing * 0.4);
    if (bottom.detail) paintLegDetail(ctx, bottom.detail, c, L + flare, bottom.legLength);
  }

  // ---- shoes --------------------------------------------------------------
  // Each shoe sits UNDER its own leg with the toe pointing outward. The legs occupy
  // -L-1..-1 and 1..L+1, so the overhang goes left on the left foot and right on the right.
  // Both shoes previously started from the same side, which pointed the right toe inward
  // and drifted further off the leg the wider the shoe got.
  ctx.fillStyle = c.shoe;
  const sw = shoe.width, sy = 10 - shoe.rise;
  const overhang = Math.max(0, sw - L);
  const leftX = -L - 1 - overhang, rightX = 1;
  ctx.fillRect(leftX, sy + legSwing * 0.4, sw, shoe.rise);
  ctx.fillRect(rightX, sy - legSwing * 0.4, sw, shoe.rise);
  if (shoe.heel) { ctx.fillRect(leftX, 10, 1, 1); ctx.fillRect(rightX + sw - 1, 10, 1, 1); }

  // ---- torso ---------------------------------------------------------------
  // Width comes from the BUILD, so a broad character gets a broad garment and the sleeves
  // still meet the shoulders. Fixed-width rects left the arms detached on broad builds.
  const inset = top.inset || 0;
  const halfTop = T - inset;
  // The bare torso goes down FIRST, at full body width. A garment narrower than the body —
  // a tank's inset, or a crop top's short height — then reveals shoulder and midriff rather
  // than a hole, and the arms at ±T always have a body to attach to. Drawing only the
  // garment left the tank top's arms floating two pixels clear of it.
  ctx.fillStyle = c.skin;
  ctx.fillRect(-T, -6 + breath, T * 2, 10);
  ctx.fillStyle = c[top.base || 'top'];
  ctx.fillRect(-halfTop, -6 + breath, halfTop * 2, top.height);
  if (top.sleeve > 0) {
    ctx.fillRect(-T - 2, -5 + breath + armSwing * 0.3, 2, top.sleeve);
    ctx.fillRect(T, -5 + breath - armSwing * 0.3, 2, top.sleeve);
  }
  ctx.fillStyle = c.skin;                                // forearms below the sleeve
  ctx.fillRect(-T - 2, -5 + top.sleeve + breath + armSwing * 0.3, 2, 9 - top.sleeve);
  ctx.fillRect(T, -5 + top.sleeve + breath - armSwing * 0.3, 2, 9 - top.sleeve);
  if (top.detail) { ctx.save(); ctx.translate(0, breath); paint(ctx, top.detail, c); ctx.restore(); }

  // ---- outerwear ----------------------------------------------------------
  if (outer) {
    ctx.save(); ctx.translate(0, breath);
    ctx.fillStyle = c[outer.base || 'outer'];
    ctx.fillRect(-T - 1, -6, (T + 1) * 2, outer.height);
    if (outer.open) {
      ctx.fillStyle = c[top.base || 'top'];              // the top shows down the opening
      ctx.fillRect(-2, -6, 4, outer.height - 1);
    }
    if (outer.detail) paint(ctx, outer.detail, c);
    ctx.restore();
    if (outer.sleeve > 0) {
      ctx.fillStyle = c[outer.base || 'outer'];
      ctx.fillRect(-T - 3, -5 + breath + armSwing * 0.3, 3, outer.sleeve);
      ctx.fillRect(T, -5 + breath - armSwing * 0.3, 3, outer.sleeve);
      ctx.fillStyle = c.skin;
      ctx.fillRect(-T - 3, -5 + outer.sleeve + breath + armSwing * 0.3, 3, 9 - outer.sleeve);
      ctx.fillRect(T, -5 + outer.sleeve + breath - armSwing * 0.3, 3, 9 - outer.sleeve);
    }
  }

  // ---- head ---------------------------------------------------------------
  ctx.save();
  ctx.translate(0, breath);
  ctx.fillStyle = c.skin;
  ctx.fillRect(-5, -16, 10, 10);
  ctx.fillStyle = c.dark;                                // eyes
  ctx.fillRect(-3, -12, 2, 2);
  ctx.fillRect(1, -12, 2, 2);
  ctx.fillStyle = shift(c.skin, -0.16);                  // mouth
  ctx.fillRect(-1, -8, 3, 1);

  if (appearance.facial && FACIAL_SHAPES[appearance.facial]) paint(ctx, FACIAL_SHAPES[appearance.facial], c);
  const hidden = appearance.headwear ? HIDES_HAIR.has(appearance.headwear) : false;
  if (!hidden && HAIR_SHAPES[appearance.hair]) paint(ctx, HAIR_SHAPES[appearance.hair], c);
  if (appearance.accessory && ACCESSORY_SHAPES[appearance.accessory]) paint(ctx, ACCESSORY_SHAPES[appearance.accessory], c);
  if (appearance.headwear && HEADWEAR_SHAPES[appearance.headwear]) paint(ctx, HEADWEAR_SHAPES[appearance.headwear], c);
  ctx.restore();
}

/**
 * Paint just the head decoration — facial, hair, accessory, headwear — into an existing
 * transform, for a caller that owns the body.
 *
 * This is the seam that lets the WORLD sprite share the creator's vocabulary. `drawPerson`
 * owns the limbs, the tools and every activity animation (mining swing, fishing, foraging),
 * and none of that should be duplicated; but its own hair/beard/hat vocabulary is the old
 * 8/3/3, so a player who picked box braids and a bucket hat got neither. Colours already
 * agreed — `_ccSyncLegacy` syncs those — so shapes were the whole mismatch.
 *
 * Facing away hides the face, matching drawPerson's own rule for the `up` direction.
 */
export function paintHeadLayers(
  ctx: CanvasRenderingContext2D, appearance: CharacterAppearanceV2, dir: string,
): void {
  const c = palette(appearance);
  const facingAway = dir === 'up';
  if (!facingAway && appearance.facial && FACIAL_SHAPES[appearance.facial]) {
    paint(ctx, FACIAL_SHAPES[appearance.facial], c);
  }
  const hidden = appearance.headwear ? HIDES_HAIR.has(appearance.headwear) : false;
  if (!hidden && HAIR_SHAPES[appearance.hair]) paint(ctx, HAIR_SHAPES[appearance.hair], c);
  if (!facingAway && appearance.accessory && ACCESSORY_SHAPES[appearance.accessory]) {
    paint(ctx, ACCESSORY_SHAPES[appearance.accessory], c);
  }
  if (appearance.headwear && HEADWEAR_SHAPES[appearance.headwear]) {
    paint(ctx, HEADWEAR_SHAPES[appearance.headwear], c);
  }
}

/**
 * Paint the garment markings that tell one top from another — collar, placket, hood — over
 * a torso the caller has already filled. Skipped when facing away, where they read as noise.
 */
export function paintTopDetail(
  ctx: CanvasRenderingContext2D, appearance: CharacterAppearanceV2, dir: string,
): void {
  if (dir === 'up') return;
  const top = TOP_SHAPES[appearance.top];
  if (top?.detail) paint(ctx, top.detail, palette(appearance));
}

/** Local-unit bounds of the whole character, used to frame previews and thumbnails. */
export const PIXEL_BOUNDS = { top: -25, bottom: 11, halfWidth: 13 };
export const PIXEL_HEAD = { top: -25, bottom: -4 };
/**
 * Just the head, for the name badge. PIXEL_HEAD runs to -4, which takes in the neck and the
 * tops of the shoulders — fine for a picker cell, but on a 26x34 badge that shrinks the face
 * to almost nothing. Stops at the chin instead, while still clearing the tallest hair.
 */
export const PIXEL_FACE = { top: -25, bottom: -5 };   // -5 leaves the chin and a beard room
/**
 * Legs and feet, for the categories that only change down there. `halfWidth` matters as much
 * as the vertical band: scaling a legs-only crop to the full body width leaves the feet tiny
 * in the middle of a mostly-empty cell.
 */
export const PIXEL_LEGS = { top: -1, bottom: 12, halfWidth: 8 };
/**
 * Which slice of the character a category's thumbnails should show.
 *
 * Framing every non-head category on the whole body made the footwear grid eight identical
 * pictures — a shoe is three pixels tall on a full-length figure. Show the part that
 * actually changes.
 */
export function thumbBandFor(category: string): { top: number; bottom: number; halfWidth?: number } {
  if (category === 'hair' || category === 'facial' || category === 'headwear' || category === 'accessory') return PIXEL_HEAD;
  if (category === 'shoes' || category === 'bottom') return PIXEL_LEGS;
  return PIXEL_BOUNDS;
}


/** Head-and-hair only, scaled to fill a small box — the "my name is" badge. */
export function drawPixelFace(
  ctx: CanvasRenderingContext2D, appearance: CharacterAppearanceV2,
  x: number, y: number, width: number, height: number,
): void {
  const scale = Math.min(width / 12, height / (PIXEL_FACE.bottom - PIXEL_FACE.top));
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(x + width / 2), Math.round(y + height / 2));
  ctx.scale(scale, scale);
  ctx.translate(0, -(PIXEL_FACE.top + PIXEL_FACE.bottom) / 2);
  drawPixelCharacter(ctx, appearance);
  ctx.restore();
}

/**
 * Draw into a context with the feet at (feetX, feetY) and the character `height`
 * destination pixels tall. Integer scale where possible so the pixel grid stays sharp.
 */
export function drawPixelCharacterAt(
  ctx: CanvasRenderingContext2D, appearance: CharacterAppearanceV2,
  feetX: number, feetY: number, height: number,
  pose: PixelPose = {},
): void {
  const units = PIXEL_BOUNDS.bottom - PIXEL_BOUNDS.top;
  const scale = height / units;
  ctx.save();
  ctx.translate(Math.round(feetX), Math.round(feetY));
  ctx.scale(scale, scale);
  // The character's feet sit at local y=+10, not 0, so without this the whole body is
  // drawn a body-length below the requested feet line — off the canvas entirely.
  ctx.translate(0, -PIXEL_BOUNDS.bottom);
  drawPixelCharacter(ctx, appearance, pose);
  ctx.restore();
}

/**
 * Fit the character into a rect, either whole or framed on the head, centred.
 *
 * Framing by BAND rather than by a zoom multiplier: the multipliers the preview used were
 * tuned against the pack's 384x512 composite, and against a 36-unit pixel character the same
 * numbers filled the canvas with an eyeball.
 */
export function drawPixelCharacterFramed(
  ctx: CanvasRenderingContext2D, appearance: CharacterAppearanceV2,
  x: number, y: number, width: number, height: number, headFramed: boolean,
  pose: PixelPose = {},
): void {
  const top = headFramed ? PIXEL_HEAD.top : PIXEL_BOUNDS.top;
  const bottom = headFramed ? PIXEL_HEAD.bottom : PIXEL_BOUNDS.bottom;
  const scale = Math.min(width / (PIXEL_BOUNDS.halfWidth * 2 + 2), height / (bottom - top));
  ctx.save();
  ctx.imageSmoothingEnabled = false;
  ctx.translate(Math.round(x + width / 2), Math.round(y + height / 2));
  ctx.scale(scale, scale);
  ctx.translate(0, -(top + bottom) / 2);
  drawPixelCharacter(ctx, appearance, pose);
  ctx.restore();
}

/**
 * Fit the character into a box, either whole or framed on the head. Returns the canvas so
 * callers can drop it straight into a grid cell.
 */
export function pixelCharacterThumb(
  appearance: CharacterAppearanceV2, band: { top: number; bottom: number; halfWidth?: number },
  width: number, height: number,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d')!;
  ctx.imageSmoothingEnabled = false;
  const { top, bottom } = band;
  const half = band.halfWidth ?? PIXEL_BOUNDS.halfWidth;
  const scale = Math.min(canvas.width / (half * 2 + 2), canvas.height / (bottom - top));
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.scale(scale, scale);
  ctx.translate(0, -(top + bottom) / 2);                 // centre the chosen band in the cell
  drawPixelCharacter(ctx, appearance);
  return canvas;
}

/** Every ID the pack ships must have a shape, or an option would render as nothing. */
export function missingShapes(): string[] {
  const gaps: string[] = [];
  const check = (category: keyof typeof PACK_IDS, table: Record<string, unknown>) => {
    for (const id of PACK_IDS[category]) if (!table[id]) gaps.push(`${category}/${id}`);
  };
  check('hair', HAIR_SHAPES);
  check('facial', FACIAL_SHAPES);
  check('headwear', HEADWEAR_SHAPES);
  check('top', TOP_SHAPES);
  check('bottom', BOTTOM_SHAPES);
  check('shoes', SHOE_SHAPES);
  check('outerwear', OUTER_SHAPES);
  check('accessory', ACCESSORY_SHAPES);
  check('body', BODY_BUILD);
  return gaps;
}

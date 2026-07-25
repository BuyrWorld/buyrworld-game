// Layered character compositor — adapted from the pack's LayeredCharacterRenderer.ts.
//
// Changes from the reference implementation, all deliberate:
//  - Colours arrive as PALETTE IDS and are resolved here, so saves stay ID-only.
//  - Draw order is read from the manifest's renderOrder rather than hard-coded, so the
//    pack stays the source of truth.
//  - Adds a composite cache keyed on the appearance. Staleness is resolved by the caller
//    comparing appearanceKey, not inside composite(), so concurrent requests (the preview
//    and a grid of option thumbnails) cannot cancel one another.
//  - Adds a synchronous `peek` path so the game loop can draw the last good composite
//    every frame without awaiting anything.
import {
  CHARACTER_FRAME, RENDER_ORDER, PACK_IDS, TINTING, HEAD_ANCHOR, FACE_ANCHOR, HEAD_CATEGORIES,
  assetPath, colorHex, hidesHair, layerAdjust,
  type CharacterAppearanceV2, type LayerCategory, type LayerAdjust,
} from './characterPack.ts';

const BODY_WIDTH: Record<string, number> = {
  body_average_a: 158, body_average_b: 147, body_athletic_a: 171, body_athletic_b: 152,
  body_slim_b: 145, body_broad_a: 188, body_broad_b: 190, body_broad_deep_a: 201,
};
const REFERENCE_WIDTH = 158;
/**
 * Lowest waistband the trunk will reach to. Bottoms start painting in earnest between rows
 * 246 and 270; the legs do not separate until past 320, so this leaves clearance while still
 * refusing to span a row where there are two legs rather than a trunk.
 */
const TRUNK_BOTTOM = 300;
/**
 * Lightness the reconstructed trunk eases between, as a MULTIPLE of the chosen skin tone's
 * own lightness — so the trunk tracks the palette instead of being pinned to a light-skin
 * value. Slightly above the tone at the top, slightly below at the waist.
 */
const TRUNK_LIGHT_TOP = 1.04, TRUNK_LIGHT_BOTTOM = 0.92;
/**
 * Widest row the trunk reconstruction will accept. The torso contour breaks in places; when
 * it does, the outward scan runs on and finds an arm, and filling that span welds the arms
 * to the body. No authored torso is this wide, so an over-wide span means the scan escaped.
 */
const MAX_TRUNK_SPAN = 150;
/**
 * Which point in the body's skin-lightness distribution the palette swatch describes. 0.75
 * treats the swatch as lit skin rather than the shadow-inclusive average, so the pale tones
 * keep their modelling. Lower it and everything darkens; raise it and the pale end washes out.
 */
const SKIN_ANCHOR_PERCENTILE = 0.75;
/** Lightness ratio treated as the brightest highlight; beyond this the easing is capped. */
const SKIN_MAX_GAIN = 1.45;
/** How far the brightest highlight travels toward white. Below 1 so lit skin stays skin. */
const SKIN_HIGHLIGHT_STRENGTH = 0.55;
/**
 * Facial alignment, derived from landmarks rather than from the width-based calibration.
 *
 * The width-derived table treated facial layers like hair — scale to fit the skull, pivot on
 * the crown — and that is the wrong model for something attached to the jaw: an 0.8 scale
 * about the crown dragged every beard up over the eyes.
 *
 * Landmarks instead. Measured on the art, the eyeliner strokes centre on y88 and the lipstick
 * on y132.5. Measured on the bodies (the dark islands in the face: brows, eyes, mouth) the
 * eyes sit at y73 and the mouth at y111. Two points fix a scale and an offset, so both
 * numbers below are computed, not tuned.
 *
 * KNOWN LIMIT: this can only be right vertically. The art's eyes are 78px apart while the
 * bodies' are 27px, so no uniform scale places both the eye line and the eye SPACING — the
 * pack's facial art is drawn for a wider head than its own bodies. Beards, stubble and
 * moustaches key off the jaw and mouth and land correctly; eyeliner and blush stay too far
 * out. Fixing that properly needs the art re-cut, not a different transform.
 */
const FACIAL_ART_EYES = 88, FACIAL_ART_MOUTH = 132.5;
const FACIAL_BODY_EYES = 73, FACIAL_BODY_MOUTH = 111;
const FACIAL_SCALE = (FACIAL_BODY_MOUTH - FACIAL_BODY_EYES) / (FACIAL_ART_MOUTH - FACIAL_ART_EYES);
const FACIAL_OFFSET_Y = FACIAL_BODY_MOUTH - FACIAL_SCALE * FACIAL_ART_MOUTH;
/** Alpha above which a pixel counts as solid art rather than a soft edge. */
const ALPHA_SOLID = 128;
/**
 * Safety cap: a detached scrap larger than this share of the hair is left alone, on the
 * assumption it is intentional. The real strays are 1–8%.
 */
const STRAY_AREA_RATIO = 0.25;
/** Pixels of slack when asking whether a blob touches the main mass. */
const STRAY_GAP = 2;
/** Garment categories that follow shoulder width (manifest `fit.scaleCategories`). */
const SCALED: LayerCategory[] = ['bottom', 'shoes', 'top', 'outerwear'];
/** Only these accessories track body width (manifest `fit.conditionalScaleCategories`). */
const SCALED_ACCESSORIES = ['acc_crossbody_bag', 'acc_tie'];

function hexToRgb(value: string): [number, number, number] {
  const hex = value.replace('#', '').padEnd(6, '0').slice(0, 6);
  return [parseInt(hex.slice(0, 2), 16), parseInt(hex.slice(2, 4), 16), parseInt(hex.slice(4, 6), 16)];
}
function rgbToHsl(red: number, green: number, blue: number): [number, number, number] {
  const r = red / 255, g = green / 255, b = blue / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const lightness = (max + min) / 2;
  if (max === min) return [0, 0, lightness];
  const delta = max - min;
  const saturation = lightness > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let hue = 0;
  if (max === r) hue = (g - b) / delta + (g < b ? 6 : 0);
  else if (max === g) hue = (b - r) / delta + 2;
  else hue = (r - g) / delta + 4;
  return [hue / 6, saturation, lightness];
}
function hueToRgb(p: number, q: number, t: number): number {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}
function hslToRgb(hue: number, saturation: number, lightness: number): [number, number, number] {
  if (saturation === 0) { const v = Math.round(lightness * 255); return [v, v, v]; }
  const q = lightness < 0.5 ? lightness * (1 + saturation) : lightness + saturation - lightness * saturation;
  const p = 2 * lightness - q;
  return [
    Math.round(hueToRgb(p, q, hue + 1 / 3) * 255),
    Math.round(hueToRgb(p, q, hue) * 255),
    Math.round(hueToRgb(p, q, hue - 1 / 3) * 255),
  ];
}
/**
 * Erase detached scraps from a head layer, in place.
 *
 * Three hair layers ship with a stray mark floating well below the hairline — afro (249px),
 * tight_curls (471px) and box_braids (124px) — which composites as a dark smear across the
 * character's chest.
 *
 * The rule is deliberately narrow, because the obvious ones are wrong. Relative area fails:
 * face_freckles' dots are 66–83% of its largest component, and blush, chinstrap and the
 * eyeliners are likewise built from separate small marks. Absolute area fails too:
 * hat_fedora's brim is a detached 138px island. So this only considers HAIR, and only removes
 * a component that is disconnected from the main mass AND lies entirely below it — a scrap
 * hanging under the hairline, which is exactly the defect and nothing else. A ponytail's tail
 * overlaps the main bounding box and is never a candidate.
 */
function despeckle(image: ImageData): void {
  const { width: w, height: h, data } = image;
  const label = new Int32Array(w * h).fill(-1);
  const areas: number[] = [];
  const boxes: [number, number, number, number][] = [];   // minX, minY, maxX, maxY
  const stack: number[] = [];

  for (let start = 0; start < w * h; start++) {
    if (label[start] !== -1 || data[start * 4 + 3] <= ALPHA_SOLID) continue;
    const id = areas.length;
    let area = 0, minX = w, minY = h, maxX = 0, maxY = 0;
    stack.push(start);
    label[start] = id;
    while (stack.length) {
      const p = stack.pop()!;
      const x = p % w, y = (p - x) / w;
      area++;
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
      if (x > 0) { const n = p - 1; if (label[n] === -1 && data[n * 4 + 3] > ALPHA_SOLID) { label[n] = id; stack.push(n); } }
      if (x < w - 1) { const n = p + 1; if (label[n] === -1 && data[n * 4 + 3] > ALPHA_SOLID) { label[n] = id; stack.push(n); } }
      if (y > 0) { const n = p - w; if (label[n] === -1 && data[n * 4 + 3] > ALPHA_SOLID) { label[n] = id; stack.push(n); } }
      if (y < h - 1) { const n = p + w; if (label[n] === -1 && data[n * 4 + 3] > ALPHA_SOLID) { label[n] = id; stack.push(n); } }
    }
    areas.push(area);
    boxes.push([minX, minY, maxX, maxY]);
  }
  if (areas.length < 2) return;

  let main = 0;
  for (let i = 1; i < areas.length; i++) if (areas[i] > areas[main]) main = i;
  const [mx0, my0, mx1, my1] = boxes[main];
  const doomed = new Set<number>();
  for (let i = 0; i < areas.length; i++) {
    if (i === main || areas[i] > areas[main] * STRAY_AREA_RATIO) continue;
    const [x0, y0, x1, y1] = boxes[i];
    const touches = x1 >= mx0 - STRAY_GAP && x0 <= mx1 + STRAY_GAP
                 && y1 >= my0 - STRAY_GAP && y0 <= my1 + STRAY_GAP;
    if (!touches && y0 > my1) doomed.add(i);          // detached AND hanging below the hair
  }
  if (!doomed.size) return;
  for (let p = 0; p < w * h; p++) if (doomed.has(label[p])) data[p * 4 + 3] = 0;
}

function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = CHARACTER_FRAME.width;
  canvas.height = CHARACTER_FRAME.height;
  return canvas;
}

/**
 * Stable cache key — two identical appearances must produce one cache entry, and two
 * DIFFERENT ones must never share. headwearColor and shoesColor were missing here when they
 * were introduced, so recolouring a hat or shoes returned the previously cached composite
 * and the change silently did nothing.
 */
export function appearanceKey(a: CharacterAppearanceV2): string {
  return [
    a.body, a.hair, a.top, a.bottom, a.shoes, a.outerwear, a.headwear, a.accessory, a.facial,
    a.skinColor, a.hairColor, a.topColor, a.bottomColor, a.outerwearColor,
    a.headwearColor ?? '', a.shoesColor ?? '',
  ].join('|');
}

export class LayeredCharacterRenderer {
  private readonly imageCache = new Map<string, Promise<HTMLImageElement>>();
  private readonly tintCache = new Map<string, HTMLCanvasElement>();
  private readonly compositeCache = new Map<string, HTMLCanvasElement>();
  private failed = false;

  /** Composed images are small and bounded by what the player actually tries on. */
  constructor(private readonly maxComposites = 48) {}

  private load(path: string): Promise<HTMLImageElement> {
    const cached = this.imageCache.get(path);
    if (cached) return cached;
    const pending = new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.decoding = 'async';
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error(`Unable to load character layer: ${path}`));
      image.src = path;
    });
    this.imageCache.set(path, pending);
    return pending;
  }

  /** Warm the layers a default character needs, so the first paint isn't blank. */
  async preload(appearance: CharacterAppearanceV2): Promise<void> {
    const paths: string[] = [assetPath('body', appearance.body), assetPath('bodySkinMask', appearance.body)];
    for (const category of RENDER_ORDER) {
      if (category === 'body') continue;
      const id = appearance[category as keyof CharacterAppearanceV2] as string | null;
      if (id) paths.push(assetPath(category, id));
    }
    await Promise.all(paths.map(p => this.load(p).catch(() => null)));
  }

  /**
   * Recolour neutral (low-saturation) pixels only. Saturated cyan/magenta rim lights and
   * deliberate garment accents are left alone, which is what keeps outlines and eyes clean.
   */
  private async tintNeutral(category: LayerCategory, id: string, hex?: string): Promise<CanvasImageSource> {
    const path = assetPath(category, id);
    if (!hex) return this.load(path);
    const key = `${path}:${hex}`;
    const cached = this.tintCache.get(key);
    if (cached) return cached;

    const source = await this.load(path);
    const canvas = makeCanvas();
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(source, 0, 0);
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;
    const target = rgbToHsl(...hexToRgb(hex));

    for (let i = 0; i < data.length; i += 4) {
      if (!data[i + 3]) continue;
      const [, saturation, lightness] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      if (saturation > TINTING.neutralSaturationThreshold) continue;
      const [r, g, b] = hslToRgb(target[0], Math.max(0.24, target[1] * TINTING.defaultStrength), lightness);
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
    }
    if (category === 'hair') despeckle(imageData);
    context.putImageData(imageData, 0, 0);
    this.tintCache.set(key, canvas);
    return canvas;
  }

  /** Skin uses the pack's per-body mask, so only skin pixels move — never eyes or outlines. */
  private async recolorBody(body: string, hex: string): Promise<HTMLCanvasElement> {
    const key = `skin:${body}:${hex}`;
    const cached = this.tintCache.get(key);
    if (cached) return cached;

    const [source, mask] = await Promise.all([
      this.load(assetPath('body', body)),
      this.load(assetPath('bodySkinMask', body)),
    ]);
    const canvas = makeCanvas();
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(source, 0, 0);
    const imageData = context.getImageData(0, 0, canvas.width, canvas.height);
    const data = imageData.data;

    const maskCanvas = makeCanvas();
    const maskContext = maskCanvas.getContext('2d', { willReadFrequently: true })!;
    maskContext.drawImage(mask, 0, 0);
    const maskData = maskContext.getImageData(0, 0, maskCanvas.width, maskCanvas.height).data;
    const target = rgbToHsl(...hexToRgb(hex));

    // The pack's skin masks are LUMINANCE masks: fully opaque everywhere, with skin
    // painted white and everything else black. Testing mask alpha (as the pack's own
    // reference renderer does) is therefore always true, which tints the whole body —
    // eyes, brows and lips included. Test the mask's brightness instead.
    const isSkin = (i: number) => data[i + 3] !== 0 && maskData[i] >= 128;

    // Pass 1: what lightness is this body's LIT skin painted at? Anchoring on the mean
    // pulls shadows into the average and renders the pale tones as featureless white faces,
    // because a palette swatch describes skin in the light, not skin averaged with its own
    // shadows. A high percentile is the lit midtone, which is what the swatch means.
    const histogram = new Int32Array(256);
    let count = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (!isSkin(i)) continue;
      histogram[Math.round(rgbToHsl(data[i], data[i + 1], data[i + 2])[2] * 255)]++;
      count++;
    }
    let seen = 0, anchor = 153;
    const wanted = count * SKIN_ANCHOR_PERCENTILE;
    for (let v = 0; v < 256; v++) { seen += histogram[v]; if (seen >= wanted) { anchor = v; break; } }
    const sourceLightness = count ? anchor / 255 : 0.6;

    // Previously only hue and saturation came from the palette and the SOURCE pixel's
    // lightness was kept, so every tone rendered at the base art's lightness — brown, deep,
    // dark and ebony all came out as pale skin with a slight hue shift.
    //
    // Tint by luminance RATIO in RGB rather than by rebuilding the pixel in HSL. Working in
    // HSL forced every skin pixel to the swatch's lightness, and because HSL lightness is not
    // perceptual, porcelain (L=0.82) flattened the face to a featureless pale mask whatever
    // curve was used. Scaling the palette colour by how light this pixel is relative to lit
    // skin instead lands the swatch exactly on the lit areas and lets shadow and highlight
    // fall out of the art's own modelling — which is the part worth preserving.
    const [baseR, baseG, baseB] = hexToRgb(hex);
    const anchorLightness = Math.max(0.04, sourceLightness);

    for (let i = 0; i < data.length; i += 4) {
      if (!isSkin(i)) continue;
      const [, , lightness] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      const ratio = lightness / anchorLightness;
      if (ratio <= 1) {
        // Shadow: a straight multiply, which cannot clip and keeps the hue exactly.
        data[i] = Math.round(baseR * ratio);
        data[i + 1] = Math.round(baseG * ratio);
        data[i + 2] = Math.round(baseB * ratio);
      } else {
        // Highlight: ease toward white instead of multiplying. Multiplying a pale swatch
        // clips its strongest channel first (porcelain's red), which desaturates the lit
        // areas to a flat white mask — the face washing out while the arms looked correct.
        const t = Math.min(1, (ratio - 1) / (SKIN_MAX_GAIN - 1)) * SKIN_HIGHLIGHT_STRENGTH;
        data[i] = Math.round(baseR + (255 - baseR) * t);
        data[i + 1] = Math.round(baseG + (255 - baseG) * t);
        data[i + 2] = Math.round(baseB + (255 - baseB) * t);
      }
    }
    context.putImageData(imageData, 0, 0);
    this.tintCache.set(key, canvas);
    return canvas;
  }

  /**
   * Rebuild the trunk the pack's bodies do not have.
   *
   * At the waist a pack body is two arms and nothing between them — 34 opaque pixels in a
   * 384-wide row, with the centre fully transparent — because clothing is expected to supply
   * the whole trunk. Any top and bottom that do not overlap therefore leave the character
   * see-through: a crew tee (hem 252) over straight jeans (waist 259) opens a 6px window on
   * every body, and a crop tee (227) over cargo trousers (259) opens 31px. The pack's own
   * preset renders have the identical hole, so there is nothing faithful to composite here.
   *
   * The bodies do still carry the torso's OUTLINE — a thin contour running from each armpit
   * down to the waist — with nothing inside it. That contour is the authored silhouette, so
   * it, not the clothing, is what the fill should follow: shaping the fill from garment edges
   * instead left transparent slivers between the fill and the body's own outline.
   *
   * Each row is therefore filled by scanning outward from the centre until the contour is
   * hit. Rows where the body is already solid are skipped, and a row whose span exceeds
   * MAX_TRUNK_SPAN is skipped too — that means the scan escaped through a break in the
   * contour and found the arms, and filling arm-to-arm produces a boxy slab.
   */
  private trunkFill(body: string, hex: string, recolored: HTMLCanvasElement): HTMLCanvasElement {
    const key = `trunk:${body}:${hex}`;
    const cached = this.tintCache.get(key);
    if (cached) return cached;

    const w = CHARACTER_FRAME.width, h = CHARACTER_FRAME.height;
    const src = recolored.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data;
    const opaque = (x: number, y: number) => src[(y * w + x) * 4 + 3] > 128;

    // Colour comes from the palette through recolorBody's own formula rather than from
    // sampling the art, which picks up outlines and garment pixels. Lightness eases from
    // TRUNK_LIGHT_TOP to TRUNK_LIGHT_BOTTOM so the trunk shades down instead of reading flat.
    const target = rgbToHsl(...hexToRgb(hex));
    const canvas = makeCanvas();
    const context = canvas.getContext('2d', { willReadFrequently: true })!;
    const out = context.createImageData(w, h);
    const centre = Math.floor(w / 2);

    let firstY = -1, lastY = -1;
    const spans: [number, number, number][] = [];
    for (let y = 0; y < TRUNK_BOTTOM; y++) {
      if (opaque(centre, y)) continue;                       // solid body here — nothing to fill
      let left = centre; while (left >= 0 && !opaque(left, y)) left--;
      let right = centre; while (right < w && !opaque(right, y)) right++;
      if (left < 0 || right >= w) continue;                  // no contour on this row
      if (right - left > MAX_TRUNK_SPAN) continue;           // escaped to the arms, not the trunk
      spans.push([y, left + 1, right - 1]);
      if (firstY < 0) firstY = y;
      lastY = y;
    }
    for (const [y, left, right] of spans) {
      const t = lastY === firstY ? 0 : (y - firstY) / (lastY - firstY);
      const [r, g, b] = hslToRgb(
        target[0], Math.max(0.18, target[1] * 0.82),
        Math.max(0.03, Math.min(0.97, target[2] * (TRUNK_LIGHT_TOP + (TRUNK_LIGHT_BOTTOM - TRUNK_LIGHT_TOP) * t))),
      );
      for (let x = left; x <= right; x++) {
        const i = (y * w + x) * 4;
        out.data[i] = r; out.data[i + 1] = g; out.data[i + 2] = b; out.data[i + 3] = 255;
      }
    }
    context.putImageData(out, 0, 0);
    this.tintCache.set(key, canvas);
    return canvas;
  }

  /** Body-fit draw: horizontal-only stretch about the frame centre (manifest `fit`). */
  private draw(context: CanvasRenderingContext2D, source: CanvasImageSource, scaleX = 1): void {
    const width = CHARACTER_FRAME.width * scaleX;
    context.drawImage(source, (CHARACTER_FRAME.width - width) / 2, 0, width, CHARACTER_FRAME.height);
  }

  /**
   * Head-attached draw: uniform scale about the HEAD anchor, plus a positional nudge.
   * `dy` is what lifts the beards — the pack paints them well below the jawline.
   * Scaling about the head (rather than the frame) is what keeps a shrunk beard on the jaw
   * and a shrunk hairstyle on the skull instead of drifting toward the frame centre.
   */
  private drawHead(
    context: CanvasRenderingContext2D, source: CanvasImageSource,
    adjust: LayerAdjust, anchor: { x: number; y: number },
  ): void {
    const { scale, dx, dy = 0 } = adjust;
    if (scale === 1 && !dx && !dy) { context.drawImage(source, 0, 0); return; }
    const w = CHARACTER_FRAME.width * scale, h = CHARACTER_FRAME.height * scale;
    // Keep the anchor fixed: anchor = anchor*scale + offset  ⇒  offset = anchor*(1 - scale)
    const x = anchor.x * (1 - scale) + dx;
    const y = anchor.y * (1 - scale) + dy;
    context.drawImage(source, x, y, w, h);
  }

  /**
   * Beards, stubble, eyeliner and cheek marks, mapped onto the body's face by landmark.
   * Uniform scale about the head's centre line, since the art is already centred there.
   */
  private drawFacial(context: CanvasRenderingContext2D, source: CanvasImageSource): void {
    const w = CHARACTER_FRAME.width * FACIAL_SCALE, h = CHARACTER_FRAME.height * FACIAL_SCALE;
    context.drawImage(source, HEAD_ANCHOR.x * (1 - FACIAL_SCALE), FACIAL_OFFSET_Y, w, h);
  }

  /**
   * Horizontal garment fit for non-reference silhouettes (manifest `fit`).
   *
   * Never below 1. The bodies leave a transparent cut-out where clothing belongs, so a
   * garment narrower than the one it was authored against stops covering that cut-out and
   * the character reads as see-through at the midriff, with bare skin down the outside of
   * each trouser leg. That is what the three sub-1 bodies (slim_b .918, average_b .930,
   * athletic_b .962) were doing. Clothing that is a touch loose is invisible; clothing that
   * exposes the body is not.
   */
  private fitFor(body: string): number {
    return Math.max(1, Math.min(1.30, (BODY_WIDTH[body] || REFERENCE_WIDTH) / REFERENCE_WIDTH));
  }

  /** The tint colour a category takes, or undefined for categories that keep their art colours. */
  private tintFor(category: LayerCategory, appearance: CharacterAppearanceV2): string | undefined {
    if (category === 'top') return colorHex('fabric', appearance.topColor);
    if (category === 'bottom') return colorHex('fabric', appearance.bottomColor);
    if (category === 'outerwear') return colorHex('fabric', appearance.outerwearColor);
    // Headwear used to borrow outerwearColor, so changing your coat changed your hat.
    // It has its own colour now; fall back for v2 saves written before that field existed.
    if (category === 'headwear') return colorHex('fabric', appearance.headwearColor || appearance.outerwearColor);
    if (category === 'shoes') return colorHex('fabric', appearance.shoesColor || 'black');
    if (category === 'hair' || category === 'facial') return colorHex('hair', appearance.hairColor);
    return undefined;                                     // accessories keep their art colours
  }

  /** Already-composed bitmap for this appearance, or null. Synchronous — safe per frame. */
  peek(appearance: CharacterAppearanceV2): HTMLCanvasElement | null {
    return this.compositeCache.get(appearanceKey(appearance)) || null;
  }

  hasFailed(): boolean { return this.failed; }

  /**
   * Compose the character. Layer order comes from the manifest; every layer is drawn into
   * the fixed 384×512 frame so nothing can drift relative to the feet anchor.
   * Returns null if this request was superseded by a newer one.
   */
  async composite(appearance: CharacterAppearanceV2): Promise<HTMLCanvasElement | null> {
    const key = appearanceKey(appearance);
    const cached = this.compositeCache.get(key);
    if (cached) return cached;

    const output = makeCanvas();
    const context = output.getContext('2d')!;
    context.imageSmoothingEnabled = false;                 // pixel art — never interpolate
    const fit = this.fitFor(appearance.body);

    try {
      for (const category of RENDER_ORDER) {
        if (category === 'body') {
          const skin = colorHex('skin', appearance.skinColor);
          const recolored = await this.recolorBody(appearance.body, skin);
          // Trunk first, then the body over it, so the contour stays crisp on top of the fill.
          this.draw(context, this.trunkFill(appearance.body, skin, recolored));
          this.draw(context, recolored);
          continue;
        }
        const id = appearance[category as keyof CharacterAppearanceV2] as string | null;
        if (!id) continue;
        // Manifest rule `hoodUpHidesHair`: the hair layer is skipped entirely.
        if (category === 'hair' && hidesHair(appearance.headwear)) continue;

        const layer = await this.tintNeutral(category, id, this.tintFor(category, appearance));
        // Head-attached layers use the calibration table and the head anchor; everything
        // else uses the manifest's body-width fit about the frame centre.
        // Facial layers are aligned from landmarks; hair and hats use the width calibration
        // about the crown, which is the right model for something sitting on the skull.
        if (category === 'facial') { this.drawFacial(context, layer); continue; }
        if (HEAD_CATEGORIES.includes(category)) {
          this.drawHead(context, layer, layerAdjust(id), HEAD_ANCHOR);
          continue;
        }

        let scaleX = 1;
        if (SCALED.includes(category)) scaleX = fit;
        else if (category === 'accessory' && SCALED_ACCESSORIES.includes(id)) scaleX = fit;
        this.draw(context, layer, scaleX);
      }
    } catch (error) {
      // A silent failure here reads as "the character never composited", which is very hard
      // to trace back to the layer that actually threw. Surface it in dev.
      if ((import.meta as any).env?.DEV) console.error('[characterCreator] composite failed:', error);
      this.failed = true;
      return null;
    }
    // NOTE: this used to discard its own result when a newer composite() call had started,
    // to stop stale art painting over the preview. But thumbnail() composites through here
    // too, so a grid of option thumbnails cancelled itself and cells came back empty at
    // random. Staleness is the CALLER's question — the preview asks it via compositeKey —
    // so always finish and cache the work.
    this.compositeCache.set(key, output);
    if (this.compositeCache.size > this.maxComposites) {
      const oldest = this.compositeCache.keys().next().value;
      if (oldest !== undefined) this.compositeCache.delete(oldest);
    }
    return output;
  }

  /**
   * Draw a composed character with its feet at (feetX, feetY) in DESTINATION pixels.
   * Integer positions, so the pixel grid stays aligned. Returns false when nothing was
   * drawn yet, letting the caller show a loading state instead of a blank hole.
   */
  drawComposite(
    context: CanvasRenderingContext2D,
    composite: HTMLCanvasElement,
    feetX: number, feetY: number, renderedHeight: number,
  ): boolean {
    const scale = renderedHeight / CHARACTER_FRAME.height;
    context.save();
    // Filtering choice by direction, not by integer-ness. Enlarging this art with bilinear
    // filtering is what made the skin look blurred — on a HiDPI screen the preview upscales
    // by ~1.8 and every edge softened. Nearest keeps it crisp when enlarging. Shrinking is
    // the opposite case: nearest drops pixel rows unevenly and reads as crunchy, so filter.
    const enlarging = scale >= 1;
    context.imageSmoothingEnabled = !enlarging;
    if (!enlarging) context.imageSmoothingQuality = 'high';
    context.drawImage(
      composite,
      Math.round(feetX - CHARACTER_FRAME.feetX * scale),
      Math.round(feetY - CHARACTER_FRAME.feetY * scale),
      Math.round(CHARACTER_FRAME.width * scale),
      Math.round(renderedHeight),
    );
    context.restore();
    return true;
  }

  /**
   * A small preview of what ONE option looks like on the player's current character.
   *
   * This is what makes the picker visual instead of a wall of names: each grid cell shows
   * the actual garment/hairstyle on the actual body, not the word "Textured Quiff".
   * Head-attached categories are framed on the head; everything else shows the whole body.
   * Results are cached like any other composite, so paging a grid is cheap.
   */
  async thumbnail(
    base: CharacterAppearanceV2, category: LayerCategory, id: string | null,
    width: number, height: number,
  ): Promise<HTMLCanvasElement | null> {
    const appearance = { ...base, [category]: id } as CharacterAppearanceV2;
    const composite = await this.composite(appearance);
    if (!composite) return null;

    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(width));
    out.height = Math.max(1, Math.round(height));
    const ctx = out.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    // Source window: head-and-shoulders for head layers, full body otherwise.
    const headFramed = HEAD_CATEGORIES.includes(category) || category === 'accessory';
    const sw = headFramed ? 190 : CHARACTER_FRAME.width;
    const sh = headFramed ? 190 : CHARACTER_FRAME.height;
    const sx = headFramed ? HEAD_ANCHOR.x - sw / 2 : 0;
    const sy = headFramed ? Math.max(0, HEAD_ANCHOR.y - 18) : 0;
    // Contain, so nothing is cropped oddly at whatever cell size the UI asks for.
    const scale = Math.min(out.width / sw, out.height / sh);
    const dw = sw * scale, dh = sh * scale;
    ctx.drawImage(composite, sx, sy, sw, sh,
      Math.round((out.width - dw) / 2), Math.round((out.height - dh) / 2),
      Math.round(dw), Math.round(dh));
    return out;
  }

  clearCaches(): void { this.tintCache.clear(); this.compositeCache.clear(); }
}

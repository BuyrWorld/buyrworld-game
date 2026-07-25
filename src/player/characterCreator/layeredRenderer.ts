// Layered character compositor — adapted from the pack's LayeredCharacterRenderer.ts.
//
// Changes from the reference implementation, all deliberate:
//  - Colours arrive as PALETTE IDS and are resolved here, so saves stay ID-only.
//  - Draw order is read from the manifest's renderOrder rather than hard-coded, so the
//    pack stays the source of truth.
//  - Adds a composite cache keyed on the appearance, plus a generation counter so a slow
//    load for a superseded selection can never paint over a newer one (race guard).
//  - Adds a synchronous `peek` path so the game loop can draw the last good composite
//    every frame without awaiting anything.
import {
  CHARACTER_FRAME, RENDER_ORDER, PACK_IDS, TINTING, HEAD_ANCHOR, HEAD_CATEGORIES,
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
/** Lightness the reconstructed trunk eases between, matching the bodies' torso shading. */
const TRUNK_LIGHT_TOP = 0.66, TRUNK_LIGHT_BOTTOM = 0.58;
/**
 * Widest row the trunk reconstruction will accept. The torso contour breaks in places; when
 * it does, the outward scan runs on and finds an arm, and filling that span welds the arms
 * to the body. No authored torso is this wide, so an over-wide span means the scan escaped.
 */
const MAX_TRUNK_SPAN = 150;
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
function makeCanvas(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = CHARACTER_FRAME.width;
  canvas.height = CHARACTER_FRAME.height;
  return canvas;
}

/** Stable cache key — two identical appearances must produce one cache entry. */
export function appearanceKey(a: CharacterAppearanceV2): string {
  return [
    a.body, a.hair, a.top, a.bottom, a.shoes, a.outerwear, a.headwear, a.accessory, a.facial,
    a.skinColor, a.hairColor, a.topColor, a.bottomColor, a.outerwearColor,
  ].join('|');
}

export class LayeredCharacterRenderer {
  private readonly imageCache = new Map<string, Promise<HTMLImageElement>>();
  private readonly tintCache = new Map<string, HTMLCanvasElement>();
  private readonly compositeCache = new Map<string, HTMLCanvasElement>();
  /** Bumped on every composite request; a stale async result is discarded. */
  private generation = 0;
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

    for (let i = 0; i < data.length; i += 4) {
      // The pack's skin masks are LUMINANCE masks: fully opaque everywhere, with skin
      // painted white and everything else black. Testing mask alpha (as the pack's own
      // reference renderer does) is therefore always true, which tints the whole body —
      // eyes, brows and lips included. Test the mask's brightness instead.
      if (!data[i + 3] || maskData[i] < 128) continue;     // outside the skin mask → untouched
      const [, , lightness] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      const [r, g, b] = hslToRgb(target[0], Math.max(0.18, target[1] * 0.82), lightness);
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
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
        TRUNK_LIGHT_TOP + (TRUNK_LIGHT_BOTTOM - TRUNK_LIGHT_TOP) * t,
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
  private drawHead(context: CanvasRenderingContext2D, source: CanvasImageSource, adjust: LayerAdjust): void {
    const { scale, dx, dy = 0 } = adjust;
    if (scale === 1 && !dx && !dy) { context.drawImage(source, 0, 0); return; }
    const w = CHARACTER_FRAME.width * scale, h = CHARACTER_FRAME.height * scale;
    // Keep the anchor fixed: anchor = anchor*scale + offset  ⇒  offset = anchor*(1 - scale)
    const x = HEAD_ANCHOR.x * (1 - scale) + dx;
    const y = HEAD_ANCHOR.y * (1 - scale) + dy;
    context.drawImage(source, x, y, w, h);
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

    const mine = ++this.generation;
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
        if (HEAD_CATEGORIES.includes(category)) { this.drawHead(context, layer, layerAdjust(id)); continue; }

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
    // A newer selection landed while we were loading — discard rather than paint stale art.
    if (mine !== this.generation) return null;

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
    // Nearest-neighbour is right only at integer scales. At the fractional scales the
    // preview actually uses (~0.9), it drops pixel rows unevenly and reads as crunchy —
    // high-quality filtering is what keeps this detailed painted art crisp.
    const integerScale = Math.abs(scale - Math.round(scale)) < 0.001;
    context.imageSmoothingEnabled = !integerScale;
    if (!integerScale) context.imageSmoothingQuality = 'high';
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

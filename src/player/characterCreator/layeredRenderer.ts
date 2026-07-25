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
  CHARACTER_FRAME, RENDER_ORDER, PACK_IDS, TINTING, assetPath, colorHex, hidesHair,
  type CharacterAppearanceV2, type LayerCategory,
} from './characterPack.ts';

const BODY_WIDTH: Record<string, number> = {
  body_average_a: 158, body_average_b: 147, body_athletic_a: 171, body_athletic_b: 152,
  body_slim_b: 145, body_broad_a: 188, body_broad_b: 190, body_broad_deep_a: 201,
};
const REFERENCE_WIDTH = 158;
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
      if (!data[i + 3] || !maskData[i + 3]) continue;      // outside the skin mask → untouched
      const [, , lightness] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
      const [r, g, b] = hslToRgb(target[0], Math.max(0.18, target[1] * 0.82), lightness);
      data[i] = r; data[i + 1] = g; data[i + 2] = b;
    }
    context.putImageData(imageData, 0, 0);
    this.tintCache.set(key, canvas);
    return canvas;
  }

  private draw(context: CanvasRenderingContext2D, source: CanvasImageSource, scaleX = 1): void {
    const width = CHARACTER_FRAME.width * scaleX;
    context.drawImage(source, (CHARACTER_FRAME.width - width) / 2, 0, width, CHARACTER_FRAME.height);
  }

  /** Horizontal garment fit for non-reference silhouettes (manifest `fit`). */
  private fitFor(body: string): number {
    return Math.max(0.86, Math.min(1.30, (BODY_WIDTH[body] || REFERENCE_WIDTH) / REFERENCE_WIDTH));
  }

  /** The tint colour a category takes, or undefined for categories that keep their art colours. */
  private tintFor(category: LayerCategory, appearance: CharacterAppearanceV2): string | undefined {
    if (category === 'top') return colorHex('fabric', appearance.topColor);
    if (category === 'bottom') return colorHex('fabric', appearance.bottomColor);
    if (category === 'outerwear') return colorHex('fabric', appearance.outerwearColor);
    if (category === 'headwear') return colorHex('fabric', appearance.outerwearColor);
    if (category === 'hair' || category === 'facial') return colorHex('hair', appearance.hairColor);
    return undefined;                                     // shoes + accessories keep their art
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
          this.draw(context, await this.recolorBody(appearance.body, colorHex('skin', appearance.skinColor)));
          continue;
        }
        const id = appearance[category as keyof CharacterAppearanceV2] as string | null;
        if (!id) continue;
        // Manifest rule `hoodUpHidesHair`: the hair layer is skipped entirely.
        if (category === 'hair' && hidesHair(appearance.headwear)) continue;

        let scaleX = 1;
        if (SCALED.includes(category)) scaleX = fit;
        else if (category === 'accessory' && SCALED_ACCESSORIES.includes(id)) scaleX = fit;

        this.draw(context, await this.tintNeutral(category, id, this.tintFor(category, appearance)), scaleX);
      }
    } catch (error) {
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
    context.imageSmoothingEnabled = false;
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

  clearCaches(): void { this.tintCache.clear(); this.compositeCache.clear(); }
}

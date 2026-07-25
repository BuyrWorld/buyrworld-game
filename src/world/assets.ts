// @ts-nocheck
// Lightweight async sprite cache.
// getSprite() returns null until loaded — callers fall back to canvas drawing.

const _cache = new Map<string, HTMLImageElement | null>();
// Keys whose image 404'd or failed to decode. Without this a broken path is
// indistinguishable from "still loading", so a bad asset stays silent forever.
const _failed = new Set<string>();

// `onSettled` fires once the image has loaded OR failed — it is a "this key will
// never change again" signal, which is what wave-based loaders need to sequence on.
// A key that previously FAILED is re-attempted (that is how callers retry). A key that
// is loaded, or still in flight, is a no-op — for the in-flight case onSettled fires
// immediately, so only call again for a key you are deliberately retrying.
export function loadSprite(key: string, src: string, onSettled?: () => void): void {
  if (_cache.has(key) && !_failed.has(key)) { if (onSettled) onSettled(); return; }
  _failed.delete(key);
  _cache.set(key, null); // mark as loading; stays null on error (canvas fallback used)
  const img = new Image();
  img.onload = () => { _cache.set(key, img); if (onSettled) onSettled(); };
  img.onerror = () => {
    _failed.add(key);
    // eslint-disable-next-line no-console
    console.warn(`[assets] failed to load "${key}" from ${src}`);
    if (onSettled) onSettled();
  };
  img.src = src;
}

export function getSprite(key: string): HTMLImageElement | null {
  return _cache.get(key) ?? null;
}

// True once the key's image errored. Callers that want to distinguish "loading"
// from "broken" (diagnostics, dev bridges) use this; renderers just fall back.
export function spriteFailed(key: string): boolean {
  return _failed.has(key);
}

// Draw a sprite centred horizontally at cx, bottom edge at bottomY.
// Returns false if the sprite is not yet loaded so the caller can draw a fallback.
export function drawSprite(
  ctx: CanvasRenderingContext2D,
  key: string,
  cx: number,
  bottomY: number,
  drawW: number,
): boolean {
  const img = getSprite(key);
  if (!img) return false;
  const dh = drawW * (img.naturalHeight / img.naturalWidth);
  ctx.drawImage(img, Math.round(cx - drawW / 2), Math.round(bottomY - dh), drawW, dh);
  return true;
}

// Mapping: V_OBJECTS id → sprite path under /assets/
export const BUILDING_SPRITE_MAP: Record<string, string> = {
  furnace:  '/assets/buildings/industrial-a.png',
  workshop: '/assets/buildings/industrial-k.png',
  depot:    '/assets/buildings/industrial-b.png',
  hall:     '/assets/buildings/suburban-e.png',
  barn:     '/assets/buildings/suburban-b.png',
  trophy:   '/assets/buildings/suburban-p.png',
  sawmill: '/assets/buildings/suburban-c.png',
};

export const NATURE_SPRITE_MAP: Record<string, string> = {
  tree_large: '/assets/nature/tree-large.png',
  tree_small: '/assets/nature/tree-small.png',
};

export const INTERIOR_SPRITE_MAP: Record<string, string> = {
  prop_machine:    '/assets/factory/machine.png',
  prop_hopper:     '/assets/factory/hopper-round.png',
  prop_conveyor:   '/assets/factory/conveyor-long.png',
  prop_cog:        '/assets/factory/cog-a.png',
  roguelike_indoor:'/assets/interior/roguelikeIndoor_transparent.png',
};

export const UI_SPRITE_MAP: Record<string, string> = {
  icon_save:  '/assets/UI/save.png',
  icon_home:  '/assets/UI/home.png',
  icon_star:  '/assets/UI/star.png',
  icon_check: '/assets/UI/checkmark.png',
};

// Mapping: stall object id → NPC vendor sprite
export const NPC_SPRITE_MAP: Record<string, string> = {
  stall_marge: '/assets/characters/mini-female-b.png',
  stall_bolt:  '/assets/characters/mini-male-e.png',
  stall_perry: '/assets/characters/mini-male-d.png',
};

// Draw a single tile (or multi-tile block) from the roguelikeIndoor tilesheet.
// col/row are 0-indexed; tileW/tileH span multiple tiles for furniture that is
// wider/taller than one cell. Each cell is 16×16px with a 1px gap (17px pitch).
export function drawFurnitureTile(
  ctx: CanvasRenderingContext2D,
  col: number,
  row: number,
  destX: number,
  destY: number,
  scale: number = 2,
  tileW: number = 1,
  tileH: number = 1,
): boolean {
  const img = getSprite('roguelike_indoor');
  if (!img) return false;
  const PITCH = 17, SZ = 16;
  ctx.drawImage(
    img,
    col * PITCH, row * PITCH, SZ * tileW, SZ * tileH,
    Math.round(destX), Math.round(destY), SZ * tileW * scale, SZ * tileH * scale,
  );
  return true;
}

export function preloadAll(): void {
  Object.entries(BUILDING_SPRITE_MAP).forEach(([k, v]) => loadSprite(`bld_${k}`, v));
  Object.entries(NPC_SPRITE_MAP).forEach(([k, v])      => loadSprite(`npc_${k}`, v));
  Object.entries(NATURE_SPRITE_MAP).forEach(([k, v])   => loadSprite(k, v));
  Object.entries(INTERIOR_SPRITE_MAP).forEach(([k, v]) => loadSprite(k, v));
  Object.entries(UI_SPRITE_MAP).forEach(([k, v])       => loadSprite(k, v));
}

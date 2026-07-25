import { describe, it, expect } from 'vitest';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import { join } from 'path';
import {
  NC_MASTER, NC_IMAGES, NC_ZONES, NC_PROPS, NC_ACTORS, actorFoot,
  themeLighting, themeStageDisplay, ncToPx, ncDepth, pickFrame,
} from '../src/data/nightclubScene.ts';
import { CLUB_THEMES } from '../src/data/clubThemes.ts';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('Nightclub v1 scene — assets', () => {
  it('every referenced image exists in public/', () => {
    const missing: string[] = [];
    for (const [key, url] of Object.entries(NC_IMAGES)) {
      const p = join(root, 'public', url.replace(/^\//, ''));
      if (!existsSync(p)) missing.push(`${key} → ${url}`);
    }
    expect(missing, missing.join('\n')).toEqual([]);
  });

  it('ships the 12 distinct crowd bodies (8 dancers + 4 walkers)', () => {
    const dancers = Object.keys(NC_IMAGES).filter(k => k.startsWith('dancer_'));
    const walkers = Object.keys(NC_IMAGES).filter(k => k.startsWith('walker_'));
    expect(dancers.length).toBe(8);
    expect(walkers.length).toBe(4);
  });

  it('every prop/actor clip frame resolves to a known image key', () => {
    const keys = new Set(Object.keys(NC_IMAGES));
    // special prop tokens resolved at runtime by state/theme
    const special = new Set(['stageDisplay', 'bar', 'gate']);
    for (const p of NC_PROPS) if (!special.has(p.img)) expect(keys.has(p.img), `prop ${p.img}`).toBe(true);
    for (const a of NC_ACTORS) for (const [state, cl] of Object.entries(a.clips))
      for (const f of cl.frames) expect(keys.has(f), `${a.id}.${state} → ${f}`).toBe(true);
  });
});

describe('Nightclub v1 scene — layout + model', () => {
  it('zones + prop placements stay within the normalised frame', () => {
    for (const [k, z] of Object.entries(NC_ZONES)) {
      expect(z.x, `zone ${k}.x`).toBeGreaterThanOrEqual(0); expect(z.x).toBeLessThanOrEqual(1);
      expect(z.y, `zone ${k}.y`).toBeGreaterThanOrEqual(0); expect(z.y).toBeLessThanOrEqual(1);
    }
    for (const p of NC_PROPS) { expect(p.x).toBeGreaterThanOrEqual(0); expect(p.x).toBeLessThanOrEqual(1); expect(p.y).toBeGreaterThanOrEqual(0); expect(p.y).toBeLessThanOrEqual(1); }
  });

  it('the DJ console is depth-sorted and sits in front of Frosty', () => {
    const console_ = NC_PROPS.find(p => p.img === 'dj_console')!;
    expect(console_, 'dj_console prop').toBeTruthy();
    // Held out of the flat prop pass so it can occlude actors standing behind it.
    expect(console_.depth).toBe(true);
    // "In front of" is decided purely by foot Y: the console's must be BELOW Frosty's.
    const frosty = NC_ACTORS.find(a => a.id === 'frosty')!;
    expect(ncDepth(console_.y)).toBeGreaterThan(ncDepth(actorFoot(frosty).y));
  });

  it('Frosty stands behind the decks but his head clears the desk', () => {
    const frosty = NC_ACTORS.find(a => a.id === 'frosty')!;
    const console_ = NC_PROPS.find(p => p.img === 'dj_console')!;
    // Logical-space geometry (the pack master maps to the game's 480×270 interior).
    const H = 270, m2c = 480 / NC_MASTER.w;
    const consoleH = 217 * m2c;                       // dj_console.png is 385×217
    const consoleTop = console_.y * H - consoleH;
    const feet = actorFoot(frosty).y * H;
    // Occluded from somewhere up his body — he is genuinely behind the booth…
    expect(feet).toBeGreaterThan(consoleTop);
    // …but his head is above the desk line, so the DJ is still visible and readable.
    expect(feet - frosty.h).toBeLessThan(consoleTop);
  });

  it('speaker towers flank the stage display without overlapping it', () => {
    const l = NC_PROPS.find(p => p.img === 'speaker_left')!;
    const r = NC_PROPS.find(p => p.img === 'speaker_right')!;
    const display = NC_PROPS.find(p => p.img === 'stageDisplay')!;
    // Symmetric about the centre line…
    expect(l.x + r.x).toBeCloseTo(1, 5);
    // …and outboard of the LED wall, which is what stopped them masking the venue name.
    expect(l.x).toBeLessThan(0.3);
    expect(r.x).toBeGreaterThan(0.7);
    // The display belongs on the screen wall, above the stage floor the speakers stand on.
    expect(display.y).toBeLessThan(l.y);
    expect(display.anchor).toBe('center');
  });

  it('every actor references a real zone and has an idle clip', () => {
    for (const a of NC_ACTORS) {
      expect(NC_ZONES[a.zone], `${a.id} zone`).toBeTruthy();
      expect(a.clips.idle, `${a.id} idle`).toBeTruthy();
      expect(a.clips.idle.frames.length).toBeGreaterThan(0);
    }
  });

  it('theme lighting/stage resolve for every club theme (reduced honoured)', () => {
    for (const t of CLUB_THEMES) {
      expect(NC_IMAGES[themeLighting(t.id, false)]).toBeTruthy();
      expect(NC_IMAGES[themeStageDisplay(t.id)]).toBeTruthy();
      expect(themeLighting(t.id, true)).toBe('lighting_reduced');
    }
    expect(themeStageDisplay('freight_night')).toBe('stage_freight');
    expect(themeLighting('chiptune_throwback', false)).toBe('lighting_chiptune');
  });

  it('ncToPx rounds to integer pixels; ncDepth orders by foot Y', () => {
    expect(ncToPx({ x: 0.5, y: 0.5 }, 480, 270)).toEqual({ x: 240, y: 135 });
    expect(ncDepth(0.3)).toBeLessThan(ncDepth(0.6));   // nearer camera draws later
  });

  it('pickFrame: single-frame clips are static; multi-frame loop is FPS-derived + phase-staggered', () => {
    const still = { frames: ['a'], fps: 1, loop: true };
    expect(pickFrame(still, 0)).toBe('a');
    expect(pickFrame(still, 99999)).toBe('a');
    const two = { frames: ['a', 'b'], fps: 5, loop: true };
    expect(pickFrame(two, 0)).toBe('a');
    expect(pickFrame(two, 100)).toBe('a');       // 0.1s * 5fps = 0.5 → floor 0
    expect(pickFrame(two, 200)).toBe('b');       // 0.2s * 5fps = 1 → b
    expect(pickFrame(two, 0, 1)).toBe('b');      // phase offset shifts the frame
    const noloop = { frames: ['a', 'b', 'c'], fps: 10, loop: false };
    expect(pickFrame(noloop, 99999)).toBe('c');  // clamps at the last frame
  });

  it('the master frame is the pack 16:9 size', () => {
    expect(NC_MASTER.w).toBe(1672);
    expect(NC_MASTER.h).toBe(941);
  });
});

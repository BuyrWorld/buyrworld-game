// @ts-nocheck
// Nightclub Asset Pack v1 — scene data + a small manifest-driven animation model.
// Adapted from the pack's implementation/nightclubSceneConfig.ts + asset manifest.
// Pure/testable: normalised (0..1) coordinates over the pack's 1672×941 master, plus
// per-actor CLIPS (state → ordered frame keys + fps + loop). v1 clips are mostly 1–2
// frames (only real frames — no faked tweening); a v2 animation pack drops into the same
// CLIPS shape with more frames and no code change. The renderer + AnimationController
// live in main.ts.

export const NC_MASTER = { w: 1672, h: 941 };

// Every runtime image the scene uses → its /public URL. Loaded lazily on club entry.
const B = '/assets/nightclub';
export const NC_IMAGES: Record<string, string> = {
  architecture: `${B}/architecture.png`,
  foreground:   `${B}/foreground.png`,
  contact_shadow: `${B}/contact_shadow.png`,
  lighting_freight:  `${B}/lighting_freight.png`,
  lighting_chiptune: `${B}/lighting_chiptune.png`,
  lighting_reduced:  `${B}/lighting_reduced.png`,
  // props
  dj_console: `${B}/props/dj_console.png`,
  speaker_left: `${B}/props/speaker_tower_left.png`,
  speaker_right: `${B}/props/speaker_tower_right.png`,
  bar_full: `${B}/props/bar_full.png`,
  bar_shortage: `${B}/props/bar_shortage.png`,
  lounge: `${B}/props/lounge_booth.png`,
  vip: `${B}/props/vip_balcony_module.png`,
  gate_open: `${B}/props/security_gate_open.png`,
  gate_closed: `${B}/props/security_gate_closed.png`,
  photo_booth: `${B}/props/photo_booth.png`,
  backstage: `${B}/props/backstage_service_rack.png`,
  noticeboard: `${B}/props/theme_noticeboard.png`,
  crates: `${B}/props/freight_crates.png`,
  planters: `${B}/props/planters.png`,
  stage_idle: `${B}/props/stage_display_idle.png`,
  stage_freight: `${B}/props/stage_display_freight.png`,
  stage_chiptune: `${B}/props/stage_display_chiptune.png`,
  // frosty
  frosty_idle_front: `${B}/frosty/idle_front.png`,
  frosty_idle_left: `${B}/frosty/idle_left.png`,
  frosty_idle_right: `${B}/frosty/idle_right.png`,
  frosty_idle_back: `${B}/frosty/idle_back.png`,
  frosty_mix_a: `${B}/frosty/dj_mix_a.png`,
  frosty_mix_b: `${B}/frosty/dj_mix_b.png`,
  frosty_talk: `${B}/frosty/talk.png`,
  frosty_celebrate: `${B}/frosty/celebrate.png`,
  // named
  roxy_idle: `${B}/named/roxy_idle.png`,
  roxy_talk: `${B}/named/roxy_talk.png`,
  bartender_idle: `${B}/named/bartender_idle.png`,
  bartender_serve: `${B}/named/bartender_serve.png`,
  bouncer_idle: `${B}/named/bouncer_idle.png`,
  bouncer_check: `${B}/named/bouncer_check.png`,
  viphost_idle: `${B}/named/vip_host_idle.png`,
  viphost_greet: `${B}/named/vip_host_greet.png`,
};
// crowd bodies (12 distinct) — added programmatically
for (let i = 1; i <= 8; i++) NC_IMAGES[`dancer_${i}`] = `${B}/crowd/dancer_0${i}.png`;
for (let i = 1; i <= 4; i++) NC_IMAGES[`walker_${i}`] = `${B}/crowd/walker_0${i}.png`;

// Interaction zones (pack config). Normalised over the master.
export const NC_ZONES: Record<string, { x: number; y: number }> = {
  entrance: { x: 0.5, y: 0.86 }, danceFloor: { x: 0.5, y: 0.59 }, bar: { x: 0.15, y: 0.5 },
  frosty: { x: 0.5, y: 0.31 }, lounge: { x: 0.8, y: 0.53 }, vip: { x: 0.86, y: 0.23 },
  photoBooth: { x: 0.91, y: 0.45 }, backstage: { x: 0.69, y: 0.34 }, exit: { x: 0.5, y: 0.94 },
};

// Prop placements — normalised anchor (bottom-centre unless noted) + a scale multiplier
// applied on top of the master→canvas factor. The stage group (display, speakers, console)
// is tuned against the real composite; the rest are still the derived-from-zone estimates.
// Re-check any change with `node scripts/capture-nightclub.mjs`.
// `layer` orders back→front among props. A prop with `depth:true` is NOT painted in the
// prop pass at all — it joins the actor depth sort at its own foot Y, so actors standing
// behind it are correctly occluded by it (the DJ console is the case that matters: a DJ
// stands BEHIND his decks, and painting all props before all actors put Frosty in front).
export interface PropPlace { img: string; x: number; y: number; scale?: number; layer?: number; anchor?: 'bottom'|'center'; depth?: boolean; }
export const NC_PROPS: PropPlace[] = [
  // back layer — stage + speakers + DJ console
  // The display sits ON the screen wall behind the stage, not on the stage floor.
  { img:'stageDisplay', x:0.5,  y:0.175, scale:1.0, layer:0, anchor:'center' },  // stageDisplay resolved by theme
  // Speakers flank the LED wall from OUTSIDE it — at 0.36/0.64 they stood inside the
  // screen frame and masked the venue name.
  { img:'speaker_left', x:0.285, y:0.335, scale:1.0, layer:1 },
  { img:'speaker_right',x:0.715, y:0.335, scale:1.0, layer:1 },
  // Depth-sorted: Frosty stands at 0.235, above the console's 0.345, so he draws first
  // and the console lands in front of him — him at the decks, not on top of them.
  { img:'dj_console',   x:0.5,  y:0.345, scale:1.0, layer:2, depth:true },
  // mid layer — bar, lounge, VIP, photo booth, backstage, noticeboard
  { img:'bar',          x:0.14, y:0.56, scale:1.0, layer:1 },   // bar resolved by shortage state
  { img:'lounge',       x:0.82, y:0.58, scale:1.0, layer:1 },
  { img:'vip',          x:0.86, y:0.28, scale:1.0, layer:1 },
  { img:'photo_booth',  x:0.92, y:0.50, scale:1.0, layer:1 },
  { img:'backstage',    x:0.69, y:0.38, scale:0.9, layer:1 },
  { img:'noticeboard',  x:0.24, y:0.30, scale:0.9, layer:1 },
  // foreground framing — gate, crates, planters
  { img:'gate',         x:0.5,  y:0.86, scale:1.0, layer:5 },   // gate resolved by vip/open state
  { img:'crates',       x:0.12, y:0.9,  scale:1.0, layer:5 },
  { img:'planters',     x:0.9,  y:0.92, scale:1.0, layer:5 },
];

// Actors: a fixed foot position (from a zone) + state→clip. Frames are image keys.
// An actor stands at its zone unless `foot` says otherwise. The two differ when the zone
// marks where the PLAYER approaches but the actor is properly behind something — Frosty
// works behind the DJ booth, so his zone (in front of the decks) is not where he stands.
export interface Clip { frames: string[]; fps: number; loop: boolean; }
export interface ActorDef { id: string; zone: string; h: number; clips: Record<string, Clip>; foot?: { x: number; y: number }; }
const clip = (frames, fps = 6, loop = true): Clip => ({ frames, fps, loop });
export function actorFoot(a: ActorDef): { x: number; y: number } {
  return a.foot || NC_ZONES[a.zone];
}
export const NC_ACTORS: ActorDef[] = [
  // Behind the decks: the console spans logical y 30.8→93.1, so feet at 0.235 (63.5)
  // leave his head and chest clear above the desk line while the booth hides his legs.
  { id:'frosty', zone:'frosty', h:34, foot:{ x:0.5, y:0.235 }, clips:{
      idle: clip(['frosty_idle_front'], 1),
      mix:  clip(['frosty_mix_a','frosty_mix_b'], 5),
      talk: clip(['frosty_talk','frosty_idle_front'], 3),
      celebrate: clip(['frosty_celebrate','frosty_idle_front'], 4),
  } },
  { id:'bartender', zone:'bar', h:32, clips:{
      idle: clip(['bartender_idle'], 1),
      serve: clip(['bartender_serve','bartender_idle'], 3),
  } },
  { id:'roxy', zone:'lounge', h:32, clips:{
      idle: clip(['roxy_idle'], 1),
      talk: clip(['roxy_talk','roxy_idle'], 3),
  } },
  { id:'bouncer', zone:'entrance', h:34, clips:{
      idle: clip(['bouncer_idle'], 1),
      check: clip(['bouncer_check','bouncer_idle'], 3),
  } },
  { id:'viphost', zone:'vip', h:32, clips:{
      idle: clip(['viphost_idle'], 1),
      greet: clip(['viphost_greet','viphost_idle'], 3),
  } },
];

// Theme → lighting overlay + stage-display prop (the pack ships freight/chiptune/reduced
// lighting; other themes fall back to the energetic freight wash).
export function themeLighting(themeId: string, reduced: boolean): string {
  if (reduced) return 'lighting_reduced';
  if (themeId === 'chiptune_throwback') return 'lighting_chiptune';
  return 'lighting_freight';
}
export function themeStageDisplay(themeId: string): string {
  if (themeId === 'freight_night') return 'stage_freight';
  if (themeId === 'chiptune_throwback') return 'stage_chiptune';
  return 'stage_idle';
}

// Convert a normalised point to canvas pixels.
export function ncToPx(p: { x: number; y: number }, cw: number, ch: number) {
  return { x: Math.round(p.x * cw), y: Math.round(p.y * ch) };
}
// Depth key from a foot Y (0..1) — larger Y = nearer the camera = drawn later.
export function ncDepth(y: number): number { return Math.round(y * 100000); }

// AnimationController frame pick: a pure function of the shared clock. `elapsedMs` is the
// nightclub's shared elapsed time; `phase` staggers pooled actors so they don't sync.
// Frame is independent of real FPS — it derives from elapsed time × clip fps.
export function pickFrame(cl: Clip, elapsedMs: number, phase = 0): string {
  if (!cl || !cl.frames.length) return '';
  if (cl.frames.length === 1) return cl.frames[0];
  const i = Math.floor((elapsedMs / 1000) * cl.fps + phase);
  const n = cl.frames.length;
  if (!cl.loop) return cl.frames[Math.min(i, n - 1)];
  return cl.frames[((i % n) + n) % n];
}

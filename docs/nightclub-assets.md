# Nightclub Asset Manifest

Honest inventory of what Club Featherstone renders from. **The reference render
(`references/nightclub/nightclub-final-reference.png`) is a development reference only** —
it is not imported, bundled, converted, or drawn at runtime (guarded by
`tests/nightclubAssets.test.ts`).

## How the scene is assembled today

Club Featherstone composites the **BuyrWorld Nightclub Asset Pack v1** — real painted art,
not canvas primitives. `_drawNightclubV1` in `src/main.ts` draws it; the scene data (zones,
prop placements, per-actor clips) lives in the pure, tested `src/data/nightclubScene.ts`.

Draw order, per the pack README:

1. **Architectural plate** — `architecture.png`, filling the canvas.
2. **Props** — back-to-front by `layer`. Three resolve by state/theme at runtime:
   `stageDisplay` (themed), `bar` (full vs shortage), `gate` (open vs closed).
3. **Theme lighting** — a full-frame overlay in `screen` blend, beat-modulated.
4. **Actors, crowd, player and depth-sorted props** — one list sorted by foot Y, so
   everything occludes correctly. Feet-anchored, with contact shadows.
5. **Foreground occlusion** — `foreground.png` over everyone.
6. **Theme pill + entry reveal** — UI, on top.

The **procedural scene is still in the file and still works.** It renders whenever the
plate has not decoded, so the club is never broken while images load or if an asset fails.

| Layer | Source | Status |
|---|---|---|
| Architecture, floor, trusses | `architecture.png` (1672×941 master) | final v1 art |
| Stage display / speakers / DJ console | pack props, theme-resolved | final v1 art |
| Bar (full + shortage), lounge, VIP, photo booth, backstage, noticeboard | pack props | final v1 art |
| Gate (open/closed), crates, planters | pack props | final v1 art |
| Lighting (freight / chiptune / reduced) | pack overlays, `screen` blend | final v1 art |
| **Frosty (DJ)** | 8 painted poses — human, no snowman | final v1 art |
| Roxy / bartender / bouncer / VIP host | 2 poses each | final v1 art |
| Crowd | 12 distinct bodies (8 dancers, 4 walkers) | final v1 art, **static poses** |
| Player | `drawPerson` — the game's own ~24px character renderer | **style mismatch, see below** |
| Contextual prompts | HTML overlay | functional |

## Animation: what is real and what is not

The `CLIPS` model in `nightclubScene.ts` maps a state to **real frames only** — there is no
tweening or faked motion anywhere in the club. `pickFrame()` derives the frame from elapsed
time × clip fps, so animation is frame-rate independent and can be phase-staggered per
actor.

What that buys today is limited by what v1 actually contains:

- **Frosty has one genuine 2-frame loop** (`dj_mix_a` / `dj_mix_b`) plus single-frame idle,
  talk and celebrate poses.
- Named NPCs have a 2-pose reaction (idle ↔ serve / talk / check / greet) that fires on
  interaction.
- **The crowd does not animate.** Twelve distinct bodies in distinct static dance poses,
  deterministically laid out. This is deliberate: v1 ships one pose per body, and inventing
  motion from a single frame would be faking it.

Real crowd animation needs a **v2 frame pack** (multiple frames per dancer). It drops into
the same `CLIPS` shape with no renderer change — that is what the model is built for.

## Known gaps

- **Crowd animation** — needs v2 frames (above).
- **The player is stylistically out of place.** Everyone else in the room is painted 2.5D
  art; the player is the game's blocky pixel sprite. His *size* is right (he depth-sorts
  and scales with the crowd) — it is the rendering style that does not match. Fixing it
  needs a painted, pack-consistent player sprite covering the customisation options the
  character creator exposes, which is a much larger art commission than a v2 crowd pack.
- **Theme coverage** — the pack ships freight, chiptune and reduced lighting. The other
  club themes fall back to the freight wash and the idle stage display.

## Checking a change

```
node scripts/capture-nightclub.mjs           # → e2e/screens/nightclub.png
```

Starts its own dev server, walks a fresh save into the club, waits for all 51 images to
decode, and screenshots the real composite (~40s). Placement numbers in
`nightclubScene.ts` are normalised (0..1) over the pack's 1672×941 master, so they are
tuned against this capture, not guessed.

**If the capture fails complaining that Vite is not serving `public/`:** this checkout is
inside OneDrive. Vite 5 builds its `publicFiles` set once at startup and maintains it from
watcher events; OneDrive's sync churn fires spurious unlink events, entries drop out, and
every public asset silently returns the `index.html` fallback — which renders as the
procedural club with no error anywhere. A fresh dev server fixes it for a while; moving the
checkout outside OneDrive fixes it properly. `vite build` copies `public/` directly and is
unaffected, so this is a local-dev problem only.

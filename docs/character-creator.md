# Character Creator — BuyrWorld Character Creator Pack v1

Honest description of what the modular character system does today, and exactly where
Animation Pack v2 connects.

## What is modular, and what is not

The **character creator and every front-facing portrait** are assembled at runtime from
separate aligned layers out of the pack. Nothing is pre-flattened: the player's appearance
is a set of asset IDs, and the compositor draws them in the manifest's order every time the
selection changes.

The **overworld character is still the game's procedural `drawPerson` sprite.** That is not
an oversight — v1 contains front-facing idle art only (`manifest.scope.includedDirections`
is `['front']`). There are no walk cycles, no side or rear views, and no dance frames, so
there is nothing to drive a moving character with. Rotating, mirroring or bobbing the
front-facing composite to fake movement is explicitly ruled out by the pack and by us.

| Surface | Renders from | Status |
|---|---|---|
| Character creator preview | modular layered composite | pack art |
| HUD portrait (`hud-portrait`) | modular layered composite | pack art, procedural fallback while loading |
| Overworld / interiors movement | procedural `drawPerson` | **unchanged until Animation Pack v2** |
| Dialogue portraits | NPC emoji//profile art | unchanged — not player art |
| Photo booth | not implemented as a player-art surface | nothing to change yet |

## Files

| Path | Purpose |
|---|---|
| `public/assets/character-creator/` | 144 runtime PNGs (136 layers + 8 skin masks) |
| `src/data/characterCreator/manifest.json` | the pack manifest, **copied verbatim** |
| `src/data/characterCreator/palettes.json` | the pack palettes, **copied verbatim** |
| `src/data/characterCreator/presets.json` | 16 presets, derived to ID form (see below) |
| `src/player/characterCreator/characterPack.ts` | pure data + compatibility + randomisation |
| `src/player/characterCreator/layeredRenderer.ts` | canvas compositor, tint + composite caches |
| `src/player/characterCreator/migration.ts` | legacy save → v2 appearance |
| `scripts/capture-creator.mjs` | screenshots the real creator at every layout |

The manifest and palettes are imported rather than transcribed, so asset IDs, draw order,
the 384×512 frame, the `(192, 480)` feet anchor and the fit rules cannot drift from the art.

**The pack folder under `Sprites/Featherstone town/Character creator/` remains the
development source** and is untouched. Preview images, contact sheets, source atlases,
validation reports, Python build scripts and the `*_neutral.png` body references are *not*
shipped — a test asserts this.

### Why `presets.json` is derived

The pack ships presets only as rendered PNGs plus a `PRESETS` tuple inside the dev-only
`render_previews.py`. Those were extracted once into ID form, and each bespoke hex colour
was snapped to its nearest palette entry (perceptually, in Lab) so that **the save format
stays ID-only** and every preset resolves to installed assets. The extraction validates each
positional field against its category prefix, so a mis-parse fails loudly rather than
silently producing a character wearing a hairstyle as a body.

## Save format

`S.appearanceV2` holds the modular appearance. It stores **stable asset IDs and palette
colour IDs** — never image paths, never hex, never a flattened PNG.

```ts
{ version: 2, body: 'body_average_a', hair: 'hair_side_part', top: 'top_crew_tee',
  bottom: 'bottom_straight_jeans', shoes: 'shoes_low_trainers',
  outerwear: null, headwear: null, accessory: null, facial: null,
  skinColor: 'light', hairColor: 'espresso', topColor: 'coral',
  bottomColor: 'denim', outerwearColor: 'charcoal' }
```

Loading goes through `loadAppearance()`, which accepts a v2 record, a legacy record, or
junk, and always returns something renderable:

- a **v2 record** has every ID validated against the installed pack; a cosmetic removed by a
  later pack degrades (required → default, optional → dropped) rather than crashing;
- anything **else** goes through `migrateLegacyAppearance()`;
- the legacy `appearance` object is **preserved and kept in step**, because the overworld
  character still draws from it. `_ccSyncLegacy()` in `main.ts` is that bridge — delete it,
  don't extend it, when v2 lands.

Unrelated player data is never read or written by the migration.

## Compatibility rules

Two rules come from the manifest, and one table is ours:

- `hoodUpHidesHair` — the hair layer is skipped entirely under a raised hood, and the UI
  says so instead of silently losing the hairstyle.
- `topBottomAndShoesAreRequired` / optional outerwear, headwear, accessory, facial.
- **Hat/hair conflicts are authored in `characterPack.ts`**, not in the manifest. The pack's
  `scope.notIncluded` explicitly lists "automatic occlusion masks for every hair-and-hat
  pairing", so which close-fitting hats clip which voluminous hairstyles is a game-side
  judgement. Conflicting options are *not offered* in the UI, randomisation can never
  generate them, and `resolveCompatibility()` repairs anything that arrives invalid.

`bodyChoiceIsNotAGenderLock` is honoured: the legacy gender flag only picks a starting
silhouette, and all eight bodies stay available with all clothing.

## Rendering

- Every layer is drawn into the fixed **384×512** frame, so nothing can drift relative to
  the **(192, 480)** feet anchor.
- Draw order is `manifest.renderOrder`, read at runtime.
- Skin is tinted through the pack's per-body `*_skin_mask.png`, so **only skin pixels move** —
  outlines and eyes are untouched.
- Fabric and hair use the pack's neutral-HLS tint: pixels above
  `tinting.neutralSaturationThreshold` (0.34) are left alone, preserving the cyan/magenta rim
  lights and deliberate garment accents.
- Garments get the manifest's horizontal fit correction for non-reference silhouettes
  (`clamp(bodyWidth / 158, 0.86, 1.30)`); hair, facial detail and headwear do not scale.
- Three caches: decoded images, tinted layers (`asset+colour`), and composed characters
  (keyed on the whole appearance). A cosmetic change re-composes **once**; the draw loop
  blits the cached bitmap each frame.
- `imageSmoothingEnabled = false` and integer destination positions throughout — no fuzzy
  scaling of pixel art.
- A **generation counter** discards a superseded async composite, so clicking three options
  quickly can never paint a stale character (the asset-selection race).
- A loading state covers the pedestal until the first composite lands.

## Checking a change

```
node scripts/capture-creator.mjs      # → e2e/screens/creator/*.png
npx vitest run tests/characterCreator.test.ts
npx playwright test e2e/character-creator.spec.ts
```

The capture script starts its own dev server and shoots every category plus 1080p, 720p,
ultrawide and couch mode, reporting page-overflow for each. If it fails claiming Vite is not
serving `public/`, see the OneDrive note in `docs/nightclub-assets.md` — same root cause.

---

## Animation Pack v2 — integration point

Everything below is the *only* work needed to move the overworld character onto pack art.

### 1. The contract v2 frames must keep

Pinned in code as `ANIMATION_V2_CONTRACT` (`characterPack.ts`) and asserted by tests:

```text
Canvas:      384 × 512
Feet anchor: 192, 480
Layer order: manifest.renderOrder (unchanged)
Frame order: declared by the v2 manifest
```

### 2. Asset paths gain a frame coordinate

`assetPath(category, id)` resolves a single idle image per layer. v2 adds a sibling that
takes an animation state and frame index, resolved from the v2 manifest's path template:

```ts
assetPath(category, id)                      // v1 — one idle image per layer
assetFramePath(category, id, state, frame)   // v2 — same layer, per animation frame
```

`layeredRenderer.ts` needs one change: `composite()` takes an optional
`{ state, frame }` and calls the frame-aware path. The tint and mask logic, the fit
correction, the caches and the draw order are all unchanged — the cache keys simply gain
`state:frame`.

### 3. Animation state stays separate from appearance

`CharacterAppearanceV2` deliberately carries **no** animation fields (a test enforces this).
Animation state is a separate, unsaved runtime concern:

```ts
interface CharacterAnimationState { state: 'idle_front' | 'walk_down' | …; frame: number }
```

So the save format does not change at all when v2 arrives.

### 4. Where the overworld swap happens

`drawPerson(...)` call sites in `src/main.ts` are the boundary. The village/interior calls
(around the `WORLD_PPL` scale constant and the interior draw path) are what get replaced by
a `CC_RENDERER.drawComposite(...)` call using the walk state for the player's facing and a
frame from a shared clock — exactly as the nightclub's `pickFrame()` already does for its
actors. Until then those call sites are untouched, and `_ccSyncLegacy()` keeps the
procedural sprite looking like the player's modular choices.

### 5. Recommended first cycles (from the pack)

```text
idle_front 4 · walk_down 8 · walk_up 8 · walk_left 8 · walk_right 8
club_bounce 8 · casual_two_step 12 · talk_front 6 · interact_front 6
```

Add diagonals only after the four cardinals pass foot-anchor and clothing-alignment QA.

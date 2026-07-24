# Task: Screen-Space Contact Shadows (Issue #2)

**Branch:** `contact-shadows-prototype` — prototype, not yet PR'd. Test it, tune it, then we polish.

## Where this came from

- **Issue #2** on this repo ("feature request: contact shadows") links to **bevyengine/bevy#16164** — a request for *screen-space shadows* in the Bevy engine.
- That Bevy issue points at the canonical reference: **Bend Studio's GDC talk "Inside Bend: Screen-Space Shadows"** (the *Days Gone* technique). A Bevy maintainer also suggests the **TinyGlade / h3r2tic variant** ([gist](https://gist.github.com/h3r2tic/9c8356bdaefbe80b1a22ae0aaee192db)) as the better modern implementation (adds interleaved gradient noise + TAA to hide banding at low step counts).

The classic algorithm: from every pixel, reconstruct the surface position from the **depth buffer**, then **ray-march toward the light** in screen space. At each step, compare the ray's height against the depth buffer; if geometry rises above the ray, the light is blocked and the pixel is in shadow. It produces sharp per-pixel *contact* shadows that shadow maps miss, at a cost of ~8–16 texture samples per pixel.

## The key insight: we don't have (or need) a depth buffer

MapLibre's `CustomLayerInterface` doesn't hand us a depth texture — that's why this plugin uses SDF/JFA + projected footprints in the first place. But a 2.5D city (extruded footprints) is a **heightfield**: every screen texel has exactly one meaningful height. So the Bend technique collapses beautifully:

| Bend (3D) | This plugin (2.5D) |
|---|---|
| Depth buffer from a depth pre-pass | **Heightmap**: rasterize buildings storing `height` in the R channel, `gl.MAX` blending so the tallest surface wins |
| Reconstruct world pos from depth | Receiver height `h0 = heightmap(uv)` — ground pixels are 0, rooftops are their building height |
| March view-space ray, depth test per step | March screen UV toward the sun: occluded when `H(uv(t)) > h0 + dist · tan(elevation)` |

No perspective reconstruction, no shadow camera, no extra geometry — the heightmap pass reuses the exact same tile/bucket buffer access the seed pass already does. **Zero additional geometry uploads.**

## New pipeline (5 passes)

```
 shadow stencil        heightmap            seed            JFA          composite
 (projected          (MAX-blend          (footprint      (distance     (blur shadow mask
  footprints,         building heights,   seeds)           field)        + AO from SDF
  FBO[2])             FBO[3])                                           + RAY MARCH FBO[3])
```

The march lives in the composite fragment shader (`contactShadow()`), so it costs one extra texture bind and ≤32 samples/pixel, merged into the same screen-multiply: `1 − (1−shadow)(1−ao)(1−contact)`.

## What the march buys us over the existing projected-footprint shadow

- **Height-correct shadow length**: a 200 m tower casts a long shadow, a 10 m shop a short one — driven by real `render_height` data, not a uniform smear.
- **Building-on-building shadows**: a rooftop is shadowed by a taller neighbor toward the sun (receiver height `h0` makes this fall out naturally).
- **Sharp contact** right at the building base — exactly what issue #2 asked for.

## New options

| Option | Default | Meaning |
|---|---|---|
| `contactShadows` | `false` | Master toggle (demo page enables it) |
| `sunElevation` | `30` | Sun angle above horizon, degrees. Shadow direction comes from the existing `shadowOffset` |
| `contactMaxDist` | `250` | Max march distance, screen px |
| `contactSteps` | `24` | Samples along the ray (hard cap 32 = `COMP_MAX_STEPS`) |
| `contactIntensity` | `0.6` | Opacity of the contact shadow term |
| `contactBias` | `3` | Start offset in px to avoid self-intersection at the receiver texel |
| `maxHeight` | `300` | Heightmap encode range in meters (RGBA8 → ~1.2 m quantization) |

## How to test

1. Check out this branch, serve the folder (`npx serve .` or any static server), open `index.html`.
2. The **Contact Shadows** control group: toggle, sun elevation, max distance, steps, intensity.
3. Good test spots: dense Manhattan at zoom 15.5+ (default view). Drop sun elevation to ~10° for dramatic long shadows; crank to 60° to verify shadows shrink.
4. Compare against the classic shadow by toggling **Enabled** off — the projected-footprint + AO path is untouched.

## Known limitations (prototype honesty)

- **Pitch is approximated away**: meters-per-pixel assumes a top-down view. At pitch 45–60° the march length is slightly wrong deeper into the screen — acceptable at low elevations, visible at elevation extremes.
- **Heightmap ≠ depth buffer under pitch**: tilted walls project outside their footprint, so silhouette edges can occlude a few px too much/too little.
- **Banding**: at low step counts you'll see discrete steps along long shadows. The TinyGlade fix (IGN dither + temporal accumulation) is the documented next step.
- **No `render_min_height` in heightmap**: elevated structures encode full height from ground, so contact under bridges/arcades will be wrong.
- Sun azimuth is derived from `shadowOffset` (matching the existing directional shadow) rather than an independent sun control — by design, so all three effects stay coherent.

## Next steps if the look lands

1. IGN/h3r2tic dither in the march + optional temporal jitter (per TinyGlade gist).
2. Pitch-correct march using the tile pos matrix (project ray endpoints through `u_matrix` instead of assuming orthographic).
3. Consider encoding heights in RGBA16F when `EXT_color_buffer_float` exists (kills quantization banding on tall cities).
4. Reply on issue #2 with results; upstream blog post (see `blog.md`).

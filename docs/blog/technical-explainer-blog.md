# Grounding 3D Buildings in MapLibre: Merging AO and Shadow into a Single GPU Pipeline

*A technical deep-dive for MapLibre enthusiasts on how we combined SDF-based ambient occlusion with projected footprint shadows into one high-performance custom layer.*

---

## Table of Contents

1. [Why Buildings Look Flat Without Shadows](#part-1-why-buildings-look-flat-without-shadows)
2. [Fake AO with SDF and the Jump Flood Algorithm](#part-2-fake-ambient-occlusion-with-sdf-and-the-jump-flood-algorithm)
3. [Projected Footprint Shadows with Stencil](#part-3-projected-footprint-shadows-with-stencil)
4. [Merging Two Techniques into One Pipeline](#part-4-merging-two-techniques-into-one-pipeline)
5. [Adding AOShadowLayer to Your Project](#part-5-adding-aoshadowlayer-to-your-project)

---

## Part 1: Why Buildings Look Flat Without Shadows

If you've used MapLibre's `fill-extrusion` layer, you know the problem. You get 3D buildings, but they hover above the ground like paper cutouts. There's no contact shadow, no ambient darkening at the base, no directional shadow stretching across the street. The buildings don't feel *grounded*.

The standard approach in game engines is a full shadow-mapping pipeline: render a depth buffer from the light's perspective, then compare against it during the scene pass. That's expensive. It requires a separate camera, a depth FBO, PCF or VSM filtering, and cascade management for large scenes. For a 2D map renderer that's already juggling hundreds of vector tiles, that's a big ask.

So we built something different. Two cheap, planar techniques -- **screen-space ambient occlusion via SDF** and **projected footprint shadows** -- merged into a single `CustomLayerInterface` that runs in four GPU passes and one screen composite.

### The Compromise: Planar Only

Both techniques operate entirely in the ground plane. There is no light-space depth buffer and no receiver/caster distinction. Buildings don't cast shadows *on each other* -- only on the ground. In exchange, we get:

- **No extra camera or projection matrix.** We reuse MapLibre's tile-to-clip matrix directly.
- **No depth texture.** The shadow is a flat mask; the AO is a distance field.
- **Four draw calls per frame** (plus JFA iterations), all on small offscreen textures.
- **A single alpha-blended quad** composited onto the map. One blend, not two.

For city-scale visualization at zoom 15-18, where you want buildings to look planted on the ground without burning your GPU budget, this is a good trade.

### What We're Building

The final layer (`AOShadowLayer`) is a single ES module that you drop into any MapLibre v5 project. It hooks into the existing fill-extrusion geometry -- the same vertex and index buffers MapLibre already uploaded -- and produces two effects:

1. **Fake ambient occlusion**: a soft, dark halo around every building footprint, giving the illusion of contact shadow.
2. **Directional footprint shadow**: an offset silhouette of each building, projected along a configurable light direction, with height-proportional length.

Both effects are composited in a single pass using screen-multiply blending: `1 - (1 - shadow) * (1 - ao)`. Where they overlap at the building base, they compound naturally without double-darkening.

---

## Part 2: Fake Ambient Occlusion with SDF and the Jump Flood Algorithm

The ambient occlusion effect answers one question: *how far is this pixel from the nearest building footprint?* Pixels close to a footprint get darkened. Pixels far away don't. The falloff is exponential, producing a soft gradient that looks like ambient light being blocked at the base of a structure.

To answer "how far" for every pixel on screen, we build a **Signed Distance Field** (SDF) -- a texture where every texel stores its distance to the nearest "seed" (building footprint edge). Computing this naively would be O(n*m) for n pixels and m seed pixels. Instead, we use the **Jump Flood Algorithm** (JFA), which computes an approximate SDF in O(log N) fullscreen passes.

### Step 1: Seed the Distance Field

We rasterize every building footprint into a 1024x1024 offscreen texture (FBO). The fragment shader doesn't output a color -- it outputs the fragment's own UV coordinate:

```glsl
void main() {
  gl_FragColor = vec4(gl_FragCoord.xy / u_res, 0.0, 1.0);
}
```

After this pass, every texel covered by a building footprint stores its own position as a "seed." Empty texels store `(0, 0, 0, 0)`.

The key insight: we're not drawing *what* the buildings look like. We're marking *where* they are, so every other pixel can later ask "how far am I from one of these?"

### Step 2: Jump Flood Algorithm

JFA works by iteratively propagating seed coordinates across the texture at decreasing step sizes. For a 1024x1024 texture, we start with stride 512 and halve it each pass: 512, 256, 128, 64, 32, 16, 8, 4, 2, 1. That's 10 fullscreen passes.

Each pass is a fullscreen quad. The fragment shader samples a 3x3 neighborhood at the current stride distance:

```glsl
for (int dy = -1; dy <= 1; dy++)
  for (int dx = -1; dx <= 1; dx++) {
    vec2 uv = v_uv + vec2(float(dx), float(dy)) * u_stride * u_texel;
    vec4 s = texture2D(u_tex, uv);
    if (s.a > 0.5) {
      float d = distance(v_uv, s.rg);
      if (d < bestD) { bestD = d; best = s.rg; }
    }
  }
```

Each texel compares its current "nearest seed" against the seeds claimed by its neighbors. If a neighbor knows about a closer seed, the texel adopts it. After log2(N) passes, every texel has converged to (approximately) the true nearest seed.

#### Why This Works: An Intuition

Think of it like a rumor spreading through a crowd. In the first round, everyone shouts across half the stadium -- you quickly learn about seeds that are far away. In the next round, you only shout across a quarter of the stadium, refining your knowledge. By the final round, you're comparing with your immediate neighbors and the answer is precise.

The two textures ping-pong: pass 1 reads from texture A, writes to texture B. Pass 2 reads B, writes A. This avoids any read-write hazard.

### Step 3: Composite with Exponential Falloff

After JFA, every texel in the final texture stores the UV coordinate of its nearest seed. In the composite shader, we compute:

```glsl
float d = distance(uv, s.rg);  // distance to nearest footprint
float ao = exp(-3.0 * d / u_radius) * u_intensity;
```

This exponential curve produces a smooth, natural-looking darkening that's strongest right at the footprint edge and fades to zero at `u_radius`. The radius is zoom-adaptive -- tighter at high zoom, wider at overview zoom -- so the AO always feels proportional to the buildings.

### Why Not a Box Blur?

A common alternative is to blur the footprint mask directly. But a blur doesn't give you a distance field -- it gives you a blurred mask. The exponential falloff from an SDF looks significantly better because the gradient is tied to actual geometric distance, not just pixel proximity. And the SDF is reusable: you could derive outlines, glow, or hit-testing from the same data.

---

## Part 3: Projected Footprint Shadows with Stencil

The second technique is a directional shadow: a dark silhouette cast by each building onto the ground, stretched in the direction opposite the light source. Unlike the AO (which is omnidirectional), this shadow has a direction and a length proportional to building height.

### The Geometry Trick

We don't generate new geometry. MapLibre's fill-extrusion bucket already contains every building's mesh -- wall quads and top/bottom caps -- with vertex attributes encoding position (`a_pos`), normal data (`a_normal_ed`), and height (`a_height`).

The vertex shader exploits the normal encoding to distinguish "top" vertices from "base" vertices:

```glsl
float t = mod(a_normal_ed.x, 2.0);  // 0 = base, 1 = top
float h = max(10.0, a_height) * u_heightScale;
gl_Position = u_matrix * vec4(a_pos + u_shadowOff * h * t, 0.0, 1.0);
```

Base vertices (`t=0`) stay in place. Top vertices (`t=1`) get displaced by `shadowOff * height`. This stretches the extrusion mesh into a flat shadow projection on the ground plane. Taller buildings produce longer shadows. The `u_shadowOff` direction is the inverse of the light direction.

This reuses MapLibre's vertex and index buffers directly -- zero additional geometry upload.

### The Overlap Problem

When you draw this shadow geometry with alpha blending, overlapping triangles accumulate darkness. The same footprint is built from many triangles, and where they overlap you get visible dark seams. Adjacent buildings also double-darken where their shadows cross.

Naive approach (alpha blending to screen):
```
Triangle A: pixel goes from 0% to 35% dark
Triangle B (overlaps A): pixel goes from 35% to 58% dark  <-- visible seam
```

### The Stencil Fix

We render the shadow into an offscreen 1024x1024 FBO as a **binary mask** (alpha = 1.0 where shadow, 0.0 elsewhere) using the **stencil buffer** to prevent any pixel from being written twice:

```javascript
gl.enable(gl.STENCIL_TEST);
gl.stencilMask(0xFF);
gl.clearStencil(0);
gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

gl.stencilFunc(gl.EQUAL, 0, 0xFF);       // only pass if stencil == 0
gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR); // on pass, set stencil to 1
```

The first triangle to touch a pixel writes it and increments the stencil to 1. Every subsequent triangle that hits the same pixel fails the stencil test and is discarded. Result: a clean, flat shadow mask with no overlap artifacts, no matter how many triangles contribute.

Blending is **disabled** during this pass -- we want a hard binary mask. The softening comes later in the composite.

### A Subtle Gotcha: MapLibre's Stencil State

MapLibre uses the stencil buffer internally for tile clipping. When your custom layer's `render()` is called, the `stencilMask` may be set to `0x00`. If you call `gl.clear(STENCIL_BUFFER_BIT)` before restoring the mask, the clear silently does nothing. On the next frame, the stencil values from the *previous* frame's shadow pass are still there (all 1s), and every fragment fails the stencil test.

The fix: always set `stencilMask(0xFF)` **before** calling `gl.clear()`. This is easy to miss and produces a baffling "shadow works on first frame, then disappears" bug.

---

## Part 4: Merging Two Techniques into One Pipeline

With both techniques working independently, the question becomes: how do you combine them without doubling the cost? The naive approach -- draw the shadow to screen, then draw the AO to screen -- produces two full-screen alpha blends and double-darkens where the effects overlap at building bases.

### The Unified Pipeline

The final implementation uses **three offscreen textures**, **three FBOs**, and **four rendering steps**:

```
Step 1: Shadow stencil  -->  FBO[2]        binary mask, stencil prevents overlap
Step 2: Seed footprints -->  FBO[0]        building UVs for JFA
Step 3: JFA ping-pong   -->  FBO[0]/[1]    distance field from seeds
Step 4: Composite        -->  Screen        reads tex[2] + tex[readIdx]
```

Only step 4 touches the map's framebuffer. Everything else happens offscreen at 1024x1024.

#### Resource Layout

| Resource | Format | Purpose |
|----------|--------|---------|
| `tex[0]`, `tex[1]` | RGBA32F (or RGBA8) | JFA ping-pong. Stores seed UV coordinates. |
| `tex[2]` | RGBA8 + LINEAR filter | Shadow mask. Binary alpha from stencil pass. |
| `fbo[0]`, `fbo[1]` | Color-only | JFA read/write targets. |
| `fbo[2]` | Color + DEPTH24_STENCIL8 | Shadow mask render target with stencil. |
| `_quad` | Float32 VBO | Fullscreen quad for JFA and composite. |

The shadow mask texture uses **LINEAR** filtering (not NEAREST) so the composite shader gets free bilinear interpolation when sampling -- effectively a sub-pixel smoothing pass at zero cost.

### The Composite Shader: Blur + Merge in One Pass

Rather than running a separate blur pass on the shadow mask (which would require additional FBO ping-pong), the blur is **built into the composite shader** as a 5x5 Gaussian tap:

```glsl
float sh = 0.0, sw = 0.0;
for (int dy = -2; dy <= 2; dy++)
  for (int dx = -2; dx <= 2; dx++) {
    float d2 = float(dx * dx + dy * dy);
    float w = exp(-0.5 * d2);
    sh += texture2D(u_shadow, v_uv + vec2(float(dx), float(dy)) * u_blurStep).a * w;
    sw += w;
  }
float shadow = (sh / sw) * u_shadowAlpha;
```

The `u_blurStep` uniform controls tap spacing: `shadowBlur / textureSize`. At 0, all 25 taps sample the same texel (sharp edge). At 2.0, taps are spaced 2 texels apart, producing a soft ~8-texel-diameter blur. Combined with LINEAR filtering on the texture, this gives smooth shadow edges without a dedicated blur pass.

The AO is computed from the JFA distance field in the same shader:

```glsl
vec4 s = texture2D(u_sdf, uv);
float d = distance(uv, s.rg);
float ao = exp(-3.0 * d / u_radius) * u_intensity;
```

And the two effects are merged with screen-multiply blending:

```glsl
float combined = 1.0 - (1.0 - shadow) * (1.0 - ao);
```

This formula ensures that where both effects overlap (at building bases), they compound naturally -- darker than either alone, but never exceeding 1.0. No double-darkening, no clamping artifacts.

#### Why Not `max(shadow, ao)`?

We tried `max()` first. It works, but the transition between shadow-dominant and AO-dominant regions has a hard edge. Screen-multiply produces a smooth blend because both contributions always increase the result, even in overlap zones.

### Performance Profile

For a typical frame at zoom 15.5 over Manhattan:

| Pass | Draw calls | Resolution | Cost |
|------|-----------|------------|------|
| Shadow stencil | 1 per tile (~4-8) | 1024x1024 | Geometry-bound, stencil is cheap |
| Seed | 1 per tile (~4-8) | 1024x1024 | Same geometry, simpler shader |
| JFA | 10 iterations | 1024x1024 | Fullscreen quad, texture-bound |
| Composite | 1 | Screen resolution | 25 shadow taps + 1 SDF read |

Total: ~20-26 draw calls, all on small textures. The JFA iterations dominate, but they're simple fullscreen quads with 9 texture reads each -- well within budget for 60fps on integrated GPUs.

Compare to a full shadow map pipeline: depth pass (full scene re-render from light view) + screen pass with PCF (16+ depth compares per pixel) + cascade management. That's 2-4x the geometry throughput and significantly more complex state management.

---

## Part 5: Adding AOShadowLayer to Your Project

The layer is a single ES module (`ao-shadow.mjs`) with no dependencies beyond MapLibre GL JS v5.x. Here's how to wire it up.

### Quick Start

**1. Copy the module** -- place `ao-shadow.mjs` alongside your HTML file.

**2. Import and create the layer:**

```javascript
import { AOShadowLayer } from './ao-shadow.mjs';

const layer = new AOShadowLayer({
  buildingsLayerId: '3d-buildings',  // your fill-extrusion layer id
  sourceId: 'openmaptiles',          // your vector source id
});
```

**3. Add it before the buildings layer:**

```javascript
map.on('load', () => {
  // ... add your vector source and fill-extrusion layer first ...
  map.addLayer(layer, '3d-buildings');  // 'beforeId' = buildings layer
});
```

**4. Sync the light direction (optional):**

```javascript
const [sx, sy] = layer.shadowOffset;
const azimuth = (Math.atan2(-sx, -sy) * 180 / Math.PI + 360) % 360;
map.setLight({ anchor: 'map', position: [1.2, azimuth, 30], intensity: 0.5 });
```

### Full Working Example

```html
<!DOCTYPE html>
<html>
<head>
  <link href="https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.css" rel="stylesheet" />
  <style>
    body { margin: 0; }
    #map { width: 100vw; height: 100vh; }
  </style>
</head>
<body>
  <div id="map"></div>
  <script src="https://unpkg.com/maplibre-gl@5/dist/maplibre-gl.js"></script>
  <script type="module">
    import { AOShadowLayer } from './ao-shadow.mjs';

    const SOURCE = 'openfreemap';
    const BUILDINGS = '3d-buildings';

    const shadowLayer = new AOShadowLayer({
      buildingsLayerId: BUILDINGS,
      sourceId: SOURCE,
    });

    const map = new maplibregl.Map({
      container: 'map',
      style: 'https://tiles.openfreemap.org/styles/bright',
      center: [-74.006, 40.7135],
      zoom: 15.5,
      pitch: 45,
      bearing: -17.6,
      canvasContextAttributes: { antialias: true },
    });

    map.on('load', () => {
      const [sx, sy] = shadowLayer.shadowOffset;
      const azimuth = (Math.atan2(-sx, -sy) * 180 / Math.PI + 360) % 360;
      map.setLight({ anchor: 'map', position: [1.2, azimuth, 30], intensity: 0.5 });

      const labelLayer = map.getStyle().layers
        .find(l => l.type === 'symbol' && l.layout?.['text-field'])?.id;

      map.addSource(SOURCE, {
        url: 'https://tiles.openfreemap.org/planet',
        type: 'vector',
      });

      map.addLayer({
        id: BUILDINGS,
        source: SOURCE,
        'source-layer': 'building',
        type: 'fill-extrusion',
        minzoom: 15,
        filter: ['!=', ['get', 'hide_3d'], true],
        paint: {
          'fill-extrusion-color': [
            'interpolate', ['linear'], ['get', 'render_height'],
            0, 'lightgray', 200, 'royalblue', 400, 'lightblue',
          ],
          'fill-extrusion-height': [
            'interpolate', ['linear'], ['zoom'],
            15, 0, 16, ['get', 'render_height'],
          ],
        },
      }, labelLayer);

      map.addLayer(shadowLayer, BUILDINGS);
    });
  </script>
</body>
</html>
```

### Configuration Reference

| Option | Default | Description |
|--------|---------|-------------|
| `buildingsLayerId` | (required) | The `id` of your `fill-extrusion` layer. |
| `sourceId` | auto-detected | The vector tile source id. Auto-detected from the buildings layer if omitted. |
| `minZoom` | `15` | Layer is hidden below this zoom. |
| `shadowOffset` | `[-0.5, 0.5]` | Shadow direction as `[x, y]`. Points away from light. |
| `heightScale` | `0.38` | Multiplier for shadow length vs building height. |
| `shadowColor` | `[0,0,0,0.35]` | Shadow RGBA. Only the alpha (index 3) is used as intensity. |
| `shadowBlur` | `2.0` | Gaussian blur radius in texels. 0 = sharp, 8 = very soft. |
| `height` | `40` | Fallback height when per-vertex height data is unavailable. |
| `sdfResolution` | `1024` | Size of the offscreen SDF texture. Higher = sharper, costs more. |
| `aoRadiusMin` | `30` | AO spread in pixels at min zoom. |
| `aoRadiusMax` | `120` | AO spread in pixels at max zoom. |
| `aoIntensity` | `0.80` | AO darkening strength (0-1+). |
| `aoOffset` | `[0, -2, -4]` | AO position offset `[x, y, z]` in pixels, rotated by map bearing. |

### Runtime Tweaking

All configuration properties are live. Change them and call `map.triggerRepaint()`:

```javascript
shadowLayer.shadowOffset = [-1.0, 0.8];
shadowLayer.shadowBlur = 4.0;
shadowLayer.aoIntensity = 0.6;
map.triggerRepaint();
```

### Compatibility Notes

- Requires **MapLibre GL JS v5.x** (uses `CustomLayerInterface` and WebGL2).
- Works with any vector tile source that has building footprint geometry (OpenFreeMap, OpenMapTiles, Mapbox Vector Tiles, etc.).
- Falls back to `RGBA8` textures if `EXT_color_buffer_float` is not available.
- The stencil renderbuffer uses `DEPTH24_STENCIL8`, which is standard WebGL2.

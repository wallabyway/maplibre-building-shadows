# Part 4: Merging Two Techniques into One Pipeline

With both techniques working independently, the question becomes: how do you combine them without doubling the cost? The naive approach -- draw the shadow to screen, then draw the AO to screen -- produces two full-screen alpha blends and double-darkens where the effects overlap at building bases.

## The Unified Pipeline

The final implementation uses **three offscreen textures**, **three FBOs**, and **four rendering steps**:

```
Step 1: Shadow stencil  -->  FBO[2]        binary mask, stencil prevents overlap
Step 2: Seed footprints -->  FBO[0]        building UVs for JFA
Step 3: JFA ping-pong   -->  FBO[0]/[1]    distance field from seeds
Step 4: Composite        -->  Screen        reads tex[2] + tex[readIdx]
```

Only step 4 touches the map's framebuffer. Everything else happens offscreen at 1024x1024.

### Resource Layout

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

### Why Not `max(shadow, ao)`?

We tried `max()` first. It works, but the transition between shadow-dominant and AO-dominant regions has a hard edge. Screen-multiply produces a smooth blend because both contributions always increase the result, even in overlap zones.

## Performance Profile

For a typical frame at zoom 15.5 over Manhattan:

| Pass | Draw calls | Resolution | Cost |
|------|-----------|------------|------|
| Shadow stencil | 1 per tile (~4-8) | 1024x1024 | Geometry-bound, stencil is cheap |
| Seed | 1 per tile (~4-8) | 1024x1024 | Same geometry, simpler shader |
| JFA | 10 iterations | 1024x1024 | Fullscreen quad, texture-bound |
| Composite | 1 | Screen resolution | 25 shadow taps + 1 SDF read |

Total: ~20-26 draw calls, all on small textures. The JFA iterations dominate, but they're simple fullscreen quads with 9 texture reads each -- well within budget for 60fps on integrated GPUs.

Compare to a full shadow map pipeline: depth pass (full scene re-render from light view) + screen pass with PCF (16+ depth compares per pixel) + cascade management. That's 2-4x the geometry throughput and significantly more complex state management.

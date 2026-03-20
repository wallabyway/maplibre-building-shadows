# Part 2: Fake Ambient Occlusion with SDF and the Jump Flood Algorithm

The ambient occlusion effect answers one question: *how far is this pixel from the nearest building footprint?* Pixels close to a footprint get darkened. Pixels far away don't. The falloff is exponential, producing a soft gradient that looks like ambient light being blocked at the base of a structure.

To answer "how far" for every pixel on screen, we build a **Signed Distance Field** (SDF) -- a texture where every texel stores its distance to the nearest "seed" (building footprint edge). Computing this naively would be O(n*m) for n pixels and m seed pixels. Instead, we use the **Jump Flood Algorithm** (JFA), which computes an approximate SDF in O(log N) fullscreen passes.

## Step 1: Seed the Distance Field

We rasterize every building footprint into a 1024x1024 offscreen texture (FBO). The fragment shader doesn't output a color -- it outputs the fragment's own UV coordinate:

```glsl
void main() {
  gl_FragColor = vec4(gl_FragCoord.xy / u_res, 0.0, 1.0);
}
```

After this pass, every texel covered by a building footprint stores its own position as a "seed." Empty texels store `(0, 0, 0, 0)`.

The key insight: we're not drawing *what* the buildings look like. We're marking *where* they are, so every other pixel can later ask "how far am I from one of these?"

## Step 2: Jump Flood Algorithm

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

### Why This Works: An Intuition

Think of it like a rumor spreading through a crowd. In the first round, everyone shouts across half the stadium -- you quickly learn about seeds that are far away. In the next round, you only shout across a quarter of the stadium, refining your knowledge. By the final round, you're comparing with your immediate neighbors and the answer is precise.

The two textures ping-pong: pass 1 reads from texture A, writes to texture B. Pass 2 reads B, writes A. This avoids any read-write hazard.

## Step 3: Composite with Exponential Falloff

After JFA, every texel in the final texture stores the UV coordinate of its nearest seed. In the composite shader, we compute:

```glsl
float d = distance(uv, s.rg);  // distance to nearest footprint
float ao = exp(-3.0 * d / u_radius) * u_intensity;
```

This exponential curve produces a smooth, natural-looking darkening that's strongest right at the footprint edge and fades to zero at `u_radius`. The radius is zoom-adaptive -- tighter at high zoom, wider at overview zoom -- so the AO always feels proportional to the buildings.

## Why Not a Box Blur?

A common alternative is to blur the footprint mask directly. But a blur doesn't give you a distance field -- it gives you a blurred mask. The exponential falloff from an SDF looks significantly better because the gradient is tied to actual geometric distance, not just pixel proximity. And the SDF is reusable: you could derive outlines, glow, or hit-testing from the same data.

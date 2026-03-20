# Part 3: Projected Footprint Shadows with Stencil

The second technique is a directional shadow: a dark silhouette cast by each building onto the ground, stretched in the direction opposite the light source. Unlike the AO (which is omnidirectional), this shadow has a direction and a length proportional to building height.

## The Geometry Trick

We don't generate new geometry. MapLibre's fill-extrusion bucket already contains every building's mesh -- wall quads and top/bottom caps -- with vertex attributes encoding position (`a_pos`), normal data (`a_normal_ed`), and height (`a_height`).

The vertex shader exploits the normal encoding to distinguish "top" vertices from "base" vertices:

```glsl
float t = mod(a_normal_ed.x, 2.0);  // 0 = base, 1 = top
float h = max(10.0, a_height) * u_heightScale;
gl_Position = u_matrix * vec4(a_pos + u_shadowOff * h * t, 0.0, 1.0);
```

Base vertices (`t=0`) stay in place. Top vertices (`t=1`) get displaced by `shadowOff * height`. This stretches the extrusion mesh into a flat shadow projection on the ground plane. Taller buildings produce longer shadows. The `u_shadowOff` direction is the inverse of the light direction.

This reuses MapLibre's vertex and index buffers directly -- zero additional geometry upload.

## The Overlap Problem

When you draw this shadow geometry with alpha blending, overlapping triangles accumulate darkness. The same footprint is built from many triangles, and where they overlap you get visible dark seams. Adjacent buildings also double-darken where their shadows cross.

Naive approach (alpha blending to screen):
```
Triangle A: pixel goes from 0% to 35% dark
Triangle B (overlaps A): pixel goes from 35% to 58% dark  <-- visible seam
```

## The Stencil Fix

We render the shadow into an offscreen 1024x1024 FBO as a **binary mask** (alpha = 1.0 where shadow, 0.0 elsewhere) using the **stencil buffer** to prevent any pixel from being written twice:

```javascript
gl.enable(gl.STENCIL_TEST);
gl.stencilMask(0xFF);
gl.clearStencil(0);
gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

gl.stencilFunc(gl.EQUAL, 0, 0xFF);   // only pass if stencil == 0
gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR); // on pass, set stencil to 1
```

The first triangle to touch a pixel writes it and increments the stencil to 1. Every subsequent triangle that hits the same pixel fails the stencil test and is discarded. Result: a clean, flat shadow mask with no overlap artifacts, no matter how many triangles contribute.

Blending is **disabled** during this pass -- we want a hard binary mask. The softening comes later in the composite.

## A Subtle Gotcha: MapLibre's Stencil State

MapLibre uses the stencil buffer internally for tile clipping. When your custom layer's `render()` is called, the `stencilMask` may be set to `0x00`. If you call `gl.clear(STENCIL_BUFFER_BIT)` before restoring the mask, the clear silently does nothing. On the next frame, the stencil values from the *previous* frame's shadow pass are still there (all 1s), and every fragment fails the stencil test.

The fix: always set `stencilMask(0xFF)` **before** calling `gl.clear()`. This is easy to miss and produces a baffling "shadow works on first frame, then disappears" bug.

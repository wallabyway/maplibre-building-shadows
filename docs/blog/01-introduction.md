# Part 1: Why Buildings Look Flat Without Shadows

If you've used MapLibre's `fill-extrusion` layer, you know the problem. You get 3D buildings, but they hover above the ground like paper cutouts. There's no contact shadow, no ambient darkening at the base, no directional shadow stretching across the street. The buildings don't feel *grounded*.

The standard approach in game engines is a full shadow-mapping pipeline: render a depth buffer from the light's perspective, then compare against it during the scene pass. That's expensive. It requires a separate camera, a depth FBO, PCF or VSM filtering, and cascade management for large scenes. For a 2D map renderer that's already juggling hundreds of vector tiles, that's a big ask.

So we built something different. Two cheap, planar techniques -- **screen-space ambient occlusion via SDF** and **projected footprint shadows** -- merged into a single `CustomLayerInterface` that runs in four GPU passes and one screen composite.

## The Compromise: Planar Only

Both techniques operate entirely in the ground plane. There is no light-space depth buffer and no receiver/caster distinction. Buildings don't cast shadows *on each other* -- only on the ground. In exchange, we get:

- **No extra camera or projection matrix.** We reuse MapLibre's tile-to-clip matrix directly.
- **No depth texture.** The shadow is a flat mask; the AO is a distance field.
- **Four draw calls per frame** (plus JFA iterations), all on small offscreen textures.
- **A single alpha-blended quad** composited onto the map. One blend, not two.

For city-scale visualization at zoom 15-18, where you want buildings to look planted on the ground without burning your GPU budget, this is a good trade.

## What We're Building

The final layer (`AOShadowLayer`) is a single ES module that you drop into any MapLibre v5 project. It hooks into the existing fill-extrusion geometry -- the same vertex and index buffers MapLibre already uploaded -- and produces two effects:

1. **Fake ambient occlusion**: a soft, dark halo around every building footprint, giving the illusion of contact shadow.
2. **Directional footprint shadow**: an offset silhouette of each building, projected along a configurable light direction, with height-proportional length.

Both effects are composited in a single pass using screen-multiply blending: `1 - (1 - shadow) * (1 - ao)`. Where they overlap at the building base, they compound naturally without double-darkening.

The next sections break down each technique, then explain how they share a single offscreen pipeline.

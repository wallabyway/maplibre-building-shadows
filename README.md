# AOShadowLayer for MapLibre GL JS

MapLibre's `fill-extrusion` layer gives you 3D buildings, but they hover above the ground like paper cutouts. **AOShadowLayer** fixes that by merging two cheap, planar techniques -- SDF-based ambient occlusion and projected footprint shadows -- into a single `CustomLayerInterface` that runs in four GPU passes and one screen composite. No shadow maps, no extra cameras, no depth textures. Just drop in a single ES module and your buildings look grounded.

**[Live Demo](https://wallabyway.github.io/maplibre-building-shadows/)**

Update: Added building shading AO.
![Screenshot](docs/screenshot0.jpg)

![Screenshot1](docs/screenshot1.jpg)

![Zoomed out — scales to the whole scene](docs/screenshot2.jpg)

https://github.com/user-attachments/assets/beb272ab-ea74-4ea9-9262-4cd5c82dbee8

## How It Works

The layer reuses MapLibre's existing fill-extrusion geometry (zero additional uploads) to produce:

- **Ambient occlusion** via Jump Flood Algorithm (JFA) to build a distance field, then exponential falloff for a soft contact shadow.
- **Directional footprint shadows** rendered into a stencil-masked offscreen FBO to eliminate triangle overlap, with a built-in Gaussian blur.
- **Screen-multiply composite** that merges both effects in one blend: `1 - (1-shadow)(1-ao)`.

![Pipeline Infographic](docs/infographic.jpg)

For the full visual walkthrough of the pipeline -- from seed pass through JFA to final composite -- see the slide deck:

![Slide Deck Explainer](docs/slidedeck-explainer.jpg)

The original PowerPoint is also available at [`docs/MapLibre_Shadow_Pipeline.pptx`](docs/MapLibre_Shadow_Pipeline.pptx).

## Quick Start

```javascript
import { AOShadowLayer } from './ao-shadow.mjs';

const layer = new AOShadowLayer({
  buildingsLayerId: '3d-buildings',
  sourceId: 'openfreemap',
});

map.on('load', () => {
  // add your fill-extrusion buildings layer first, then:
  map.addLayer(layer, '3d-buildings');
});
```

Open [`index.html`](index.html) for a complete working example with interactive sliders.

## Technical Blog

A five-part technical explainer lives in [`docs/blog/`](docs/blog/):

1. [Introduction & Motivation](docs/blog/01-introduction.md)
2. [Fake AO with SDF & Jump Flood Algorithm](docs/blog/02-fake-ao-sdf-jfa.md)
3. [Projected Footprint Shadows with Stencil](docs/blog/03-footprint-shadow.md)
4. [Merging the Pipeline](docs/blog/04-merging-the-pipeline.md)
5. [Usage Guide & Configuration](docs/blog/05-usage-guide.md)

Or read the [full merged article](docs/blog/technical-explainer-blog.md).

## Performance

CPU overhead is negligible — typically **0.4–0.6 ms per frame** (under 3% of a 16.6 ms frame budget at 60 fps). The shadow pass is the only measurable cost at ~0.05 ms avg; seed, JFA, and composite are effectively free. Peak spikes of 6–13 ms are caused by browser GC or MapLibre tile decode, not this plugin. Tested at zoom 15–18 with 2–5 visible tiles and 90k–450k triangles per frame.

### GPU Resources

~**40 MB** VRAM at default `sdfResolution: 1024` (3 textures + stencil renderbuffer). Falls to ~12 MB without float texture support, or ~10 MB at `sdfResolution: 512`. ~35 draw calls/frame, ~10 FBO switches (JFA ping-pong). Zero geometry uploads — reuses MapLibre's existing buffers. All shaders are GLSL ES 1.0. For mobile ports, use `sdfResolution: 512` and consider RGBA16F instead of RGBA32F for JFA textures.

## License

MIT

## Compatibility

- MapLibre GL JS **v5.x** (WebGL2, `CustomLayerInterface`)
- Any vector tile source with building footprint geometry
- Falls back to RGBA8 if `EXT_color_buffer_float` is unavailable

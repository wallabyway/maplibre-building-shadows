# AOShadowLayer for MapLibre GL JS

MapLibre's `fill-extrusion` layer gives you 3D buildings, but they hover above the ground like paper cutouts. **AOShadowLayer** fixes that by merging two cheap, planar techniques -- SDF-based ambient occlusion and projected footprint shadows -- into a single `CustomLayerInterface` that runs in four GPU passes and one screen composite. No shadow maps, no extra cameras, no depth textures. Just drop in a single ES module and your buildings look grounded.

**[Live Demo](https://wallabyway.github.io/maplibre-building-shadows/)**

![Screenshot](docs/screenshot1.jpg)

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

## License

MIT

## Compatibility

- MapLibre GL JS **v5.x** (WebGL2, `CustomLayerInterface`)
- Any vector tile source with building footprint geometry
- Falls back to RGBA8 if `EXT_color_buffer_float` is unavailable

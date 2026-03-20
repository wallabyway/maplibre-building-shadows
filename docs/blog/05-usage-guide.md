# Part 5: Adding AOShadowLayer to Your Project

The layer is a single ES module (`ao-shadow.mjs`) with no dependencies beyond MapLibre GL JS v5.x. Here's how to wire it up.

## Quick Start

### 1. Copy the Module

Place `ao-shadow.mjs` alongside your HTML file (or import it from wherever you serve static assets).

### 2. Import and Create the Layer

```javascript
import { AOShadowLayer } from './ao-shadow.mjs';

const layer = new AOShadowLayer({
  buildingsLayerId: '3d-buildings',  // your fill-extrusion layer id
  sourceId: 'openmaptiles',          // your vector source id
});
```

### 3. Add It Before the Buildings Layer

The layer must be inserted **below** the fill-extrusion layer in the stack so the 3D buildings render on top of the shadows:

```javascript
map.on('load', () => {
  // ... add your vector source and fill-extrusion layer first ...

  map.addLayer(layer, '3d-buildings');  // 'beforeId' = buildings layer
});
```

### 4. Sync the Light Direction (Optional)

To make MapLibre's built-in fill-extrusion shading match the shadow direction:

```javascript
function syncLight() {
  const [sx, sy] = layer.shadowOffset;
  const azimuth = (Math.atan2(-sx, -sy) * 180 / Math.PI + 360) % 360;
  map.setLight({ anchor: 'map', position: [1.2, azimuth, 30], intensity: 0.5 });
}
syncLight();
```

## Full Working Example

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
      // Sync fill-extrusion shading with shadow direction
      const [sx, sy] = shadowLayer.shadowOffset;
      const azimuth = (Math.atan2(-sx, -sy) * 180 / Math.PI + 360) % 360;
      map.setLight({ anchor: 'map', position: [1.2, azimuth, 30], intensity: 0.5 });

      // Find the first label layer to insert buildings below it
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

      // Insert shadow layer BELOW the buildings
      map.addLayer(shadowLayer, BUILDINGS);
    });
  </script>
</body>
</html>
```

## Configuration Reference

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

## Runtime Tweaking

All configuration properties are live. Change them and call `map.triggerRepaint()`:

```javascript
shadowLayer.shadowOffset = [-1.0, 0.8];
shadowLayer.shadowBlur = 4.0;
shadowLayer.aoIntensity = 0.6;
map.triggerRepaint();
```

## Compatibility Notes

- Requires **MapLibre GL JS v5.x** (uses `CustomLayerInterface` and WebGL2).
- Works with any vector tile source that has building footprint geometry (OpenFreeMap, OpenMapTiles, Mapbox Vector Tiles, etc.).
- Falls back to `RGBA8` textures if `EXT_color_buffer_float` is not available.
- The stencil renderbuffer uses `DEPTH24_STENCIL8`, which is standard WebGL2.

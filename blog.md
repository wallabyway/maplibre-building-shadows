# Contact Shadows for MapLibre Buildings: Ray-Marching a City Heightmap

*How a feature request from the Bevy game engine led to screen-space shadows on a web map — with no depth buffer, no shadow maps, and no extra geometry.*

---

## Highlight 1 — The problem: buildings that float

MapLibre's `fill-extrusion` layer renders 3D buildings, but they sit on the map like paper cutouts — no grounding, no contact with the street. Real-time shadow mapping would mean extra cameras, depth textures, and scene re-renders. Screen-space contact shadows promise the sharp, per-pixel grounding that shadow maps struggle with — but they classically require a depth buffer, which MapLibre's custom-layer API doesn't give you.

<figure prompt>
"Clean infographic, flat design, dark navy background: split-screen comparison of the same isometric city block of extruded 3D buildings on a street map. Left side labeled 'WITHOUT CONTACT SHADOWS' — buildings look flat and floating, no grounding shadows. Right side labeled 'WITH CONTACT SHADOWS' — crisp dark shadows hug the building bases and stretch away from the sun. A small sun icon in the top-right corner. Minimal text, generous whitespace, modern tech-blog aesthetic, 16:9."
</figure>

## Highlight 2 — The idea came from a game engine

The trail: our issue #2 → Bevy engine issue #16164 → Bend Studio's GDC talk "Inside Bend: Screen-Space Shadows" (the *Days Gone* technique), with a maintainer nod to the TinyGlade variant as the better reference. The algorithm: from every pixel, march a short ray toward the sun through the screen's depth buffer; if geometry rises above the ray, the pixel is shadowed. Typically just 8–16 samples per pixel — cheap enough for AAA games at 60 fps, and perfect for a map.

<figure prompt>
"Technical infographic, flat vector style: a cross-section diagram of a street with two buildings. From a point on the ground, a dotted ray travels up and to the right toward a sun icon, passing through 8 evenly-spaced sample points marked with small circles. The ray is blocked where it meets the second building's silhouette — that sample point glows red and is labeled 'occluded'. Earlier sample points are green, labeled 'clear'. Caption at bottom: 'Ray-march toward the sun: 8-16 depth tests per pixel'. Clean lines, muted blue/orange palette, white background, 16:9."
</figure>

## Highlight 3 — The trick: a city is a heightfield, not a depth buffer

Here's the insight that makes it all work: a 2.5D city of extruded footprints isn't a full 3D scene — every point on the ground has exactly one building height above it. So instead of a depth buffer, we rasterize a **heightmap**: buildings drawn into an offscreen texture where each texel stores the tallest building height in meters, using GPU `MAX` blending so rooftops always beat walls. One extra pass, reusing the exact same tile geometry buffers the plugin already reads — zero new geometry uploads.

<figure prompt>
"Technical infographic, flat design: three-panel left-to-right flow. Panel 1: wireframe extruded city buildings labeled 'vector tile geometry (reused)'. Panel 2: a grayscale top-down heatmap of the same city block — white = tall buildings, black = ground — labeled 'heightmap texture (meters)'. Panel 3: a small GPU chip icon with text 'MAX blending: tallest surface wins'. Arrows connect the panels. Dark slate background, cyan and amber accents, minimal sans-serif labels, 16:9."
</figure>

## Highlight 4 — The march: ground vs. rooftop receivers

The elegant part of heightfield marching: the receiver's own height comes free from the same texture. A ground pixel starts its ray at height 0 and is shadowed by any building toward the sun. A rooftop pixel starts at its own building's height, so it ignores its own footprint but is correctly shadowed by a taller neighbor. The occlusion test is one line: `H(uv) > h0 + distance × tan(sunElevation)`. Shadow length now scales with real building heights from the tile data — towers throw long shadows, shops short ones.

<figure prompt>
"Cross-section infographic, flat vector, white background: city skyline with three buildings of increasing height (small shop, mid-rise, tower). Two rays arc from the sun at top-right at a 30-degree elevation angle. Ray A lands on the street, blocked by the tower — the street point is dark. Ray B starts on the mid-rise rooftop and passes just over the shop, labeled 'starts at receiver height h0'. Annotate the formula 'H > h0 + d·tan(elevation)' in a monospace font box. Warm sunlight gradient, soft gray building fills, 16:9."
</figure>

## Highlight 5 — It slots into the existing pipeline as one more multiply

The plugin already ran four GPU passes: projected-footprint shadow mask, SDF seed, Jump Flood distance field, and a screen-multiply composite. The contact shadow adds one heightmap pass and folds into the composite shader as a third occlusion term: `1 − (1−shadow)(1−ao)(1−contact)`. No new render targets beyond a single RGBA8 texture (~4 MB), no changes to the existing effects — toggle it off and the classic look is bit-for-bit intact.

<figure prompt>
"Horizontal pipeline infographic, dark background, neon-accent flat design: five rounded boxes connected by glowing arrows, labeled '1 SHADOW STENCIL', '2 HEIGHTMAP (new)' — this box highlighted in amber with a 'NEW' badge — '3 SDF SEED', '4 JUMP FLOOD', '5 COMPOSITE'. Under the composite box, a small equation: '1 − (1−shadow)(1−ao)(1−contact)'. Subtle grid background, monospace labels, 16:9."
</figure>

## Highlight 6 — The cost: one texture, ~24 samples per pixel

Performance stays in the same league as the original plugin: the heightmap pass is a duplicate of the (nearly free) seed pass, and the march adds up to 24 heightmap reads per pixel inside a shader that was already sampling 25 times for the blur. Tunables — sun elevation, march distance, step count, intensity — are exposed as constructor options and demo sliders. Known prototype gaps: pitch foreshortening is approximated, and low step counts show banding (the TinyGlade IGN-dither trick is the documented fix).

<figure prompt>
"Dashboard-style infographic, dark UI aesthetic: a row of four stat cards. Card 1: '+4 MB' with a texture icon, caption 'VRAM (RGBA8 heightmap)'. Card 2: '≤32' with a sampling/radar icon, caption 'samples per pixel'. Card 3: '~0 ms' with a stopwatch icon, caption 'added CPU cost'. Card 4: '1 line' with a code bracket icon, caption 'occlusion test in GLSL'. Below, a small warning strip in amber: 'prototype: pitch approximated · banding at low step counts'. Flat cards, rounded corners, 16:9."
</figure>

---

*Prototype lives on branch `contact-shadows-prototype`. See `task.md` for the full design notes and limitation list.*

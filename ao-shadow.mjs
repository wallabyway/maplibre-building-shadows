/**
 * AOShadowLayer — Combined ground AO (SDF / JFA) + directional building
 * shadows in a single MapLibre CustomLayerInterface.
 * Compatible with MapLibre GL JS v5.x.
 *
 * Pipeline: shadow stencil → seed → JFA → combined composite (with blur).
 */

// ── Shadow shaders ──────────────────────────────────────────────────
const SHAD_VS = `
  uniform mat4 u_matrix;
  uniform vec2 u_shadowOff;
  uniform float u_heightScale;
  attribute vec2 a_pos;
  attribute vec4 a_normal_ed;
  attribute float a_height;
  void main() {
    float t = mod(a_normal_ed.x, 2.0);
    float h = max(10.0, a_height) * u_heightScale;
    gl_Position = u_matrix * vec4(a_pos + u_shadowOff * h * t, 0.0, 1.0);
  }`;
const SHAD_FS = `
  precision highp float;
  void main() { gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }`;

// ── AO seed: rasterise footprints → store screen coords ─────────────
const SEED_VS = `
  uniform mat4 u_matrix;
  attribute vec2 a_pos;
  void main() { gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0); }`;
const SEED_FS = `
  precision highp float;
  uniform vec2 u_res;
  void main() { gl_FragColor = vec4(gl_FragCoord.xy / u_res, 0.0, 1.0); }`;

// ── JFA: Jump Flood Algorithm ───────────────────────────────────────
const JFA_VS = `
  attribute vec2 a_pos;
  varying vec2 v_uv;
  void main() { v_uv = a_pos * 0.5 + 0.5; gl_Position = vec4(a_pos, 0.0, 1.0); }`;
const JFA_FS = `
  precision highp float;
  uniform sampler2D u_tex;
  uniform float u_stride;
  uniform vec2 u_texel;
  varying vec2 v_uv;
  void main() {
    vec2 best = vec2(0.0);
    float bestD = 1e10, found = 0.0;
    for (int dy = -1; dy <= 1; dy++)
      for (int dx = -1; dx <= 1; dx++) {
        vec2 uv = v_uv + vec2(float(dx), float(dy)) * u_stride * u_texel;
        if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) {
          vec4 s = texture2D(u_tex, uv);
          if (s.a > 0.5) {
            float d = distance(v_uv, s.rg);
            if (d < bestD) { bestD = d; best = s.rg; found = 1.0; }
          }
        }
      }
    gl_FragColor = found > 0.5 ? vec4(best, 0.0, 1.0) : vec4(0.0);
  }`;

// ── Combined composite: blurred shadow mask + AO from SDF ───────────
const COMP_FS = `
  precision highp float;
  uniform sampler2D u_sdf, u_shadow;
  uniform float u_radius, u_intensity, u_shadowAlpha;
  uniform vec2 u_offset, u_blurStep;
  varying vec2 v_uv;
  void main() {
    float sh = 0.0, sw = 0.0;
    for (int dy = -2; dy <= 2; dy++)
      for (int dx = -2; dx <= 2; dx++) {
        float d2 = float(dx * dx + dy * dy);
        float w = exp(-0.5 * d2);
        sh += texture2D(u_shadow, v_uv + vec2(float(dx), float(dy)) * u_blurStep).a * w;
        sw += w;
      }
    float shadow = (sh / sw) * u_shadowAlpha;

    vec2 uv = v_uv - u_offset;
    vec4 s = texture2D(u_sdf, uv);
    float ao = 0.0;
    if (s.a > 0.5) {
      float d = distance(uv, s.rg);
      if (d < u_radius)
        ao = exp(-3.0 * d / u_radius) * u_intensity;
    }
    float combined = 1.0 - (1.0 - shadow) * (1.0 - ao);
    if (combined < 0.001) discard;
    gl_FragColor = vec4(0.0, 0.0, 0.0, combined);
  }`;

// ── Helpers ─────────────────────────────────────────────────────────
function mkProg(gl, vSrc, fSrc) {
  const cs = (t, s) => {
    const sh = gl.createShader(t);
    gl.shaderSource(sh, s); gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      console.error('[ao-shadow]', gl.getShaderInfoLog(sh));
    return sh;
  };
  const p = gl.createProgram();
  gl.attachShader(p, cs(gl.VERTEX_SHADER, vSrc));
  gl.attachShader(p, cs(gl.FRAGMENT_SHADER, fSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS))
    console.error('[ao-shadow] link:', gl.getProgramInfoLog(p));
  return p;
}

function mkTex(gl, N, useFloat) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  const [ifmt, fmt, tp] = useFloat
    ? [gl.RGBA32F, gl.RGBA, gl.FLOAT]
    : [gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE];
  gl.texImage2D(gl.TEXTURE_2D, 0, ifmt, N, N, 0, fmt, tp, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return t;
}

// ── Layer ───────────────────────────────────────────────────────────
export class AOShadowLayer {
  constructor(opts = {}) {
    this.id = opts.id || 'ao-shadow';
    this.type = 'custom';
    this.renderingMode = '2d';
    this._layerId = opts.buildingsLayerId;
    this._sourceId = opts.sourceId || null;
    this._minZoom = opts.minZoom ?? 15;

    // shadow
    this.shadowColor = opts.shadowColor ?? [0, 0, 0, 0.35];
    this._height = opts.height ?? 40;
    this._heightScale = opts.heightScale ?? 0.38;
    this.shadowOffset = opts.shadowOffset ?? [-0.5, 0.5];
    this.shadowBlur = opts.shadowBlur ?? 2.0;

    // ao
    this._sdfRes = opts.sdfResolution ?? 1024;
    this.aoRadiusMin = opts.aoRadiusMin ?? 30;
    this.aoRadiusMax = opts.aoRadiusMax ?? 120;
    this._maxZoom = opts.maxZoom ?? 20;
    this.aoIntensity = opts.aoIntensity ?? 0.80;
    this.aoOffset = opts.aoOffset ?? [0, -2, -4];
  }

  onAdd(map, gl) {
    this._map = map;
    const N = this._sdfRes;

    // shadow mask program (binary stenciled output)
    this._sp = mkProg(gl, SHAD_VS, SHAD_FS);
    this._su = {
      matrix:    gl.getUniformLocation(this._sp, 'u_matrix'),
      shadowOff: gl.getUniformLocation(this._sp, 'u_shadowOff'),
      hScale:    gl.getUniformLocation(this._sp, 'u_heightScale'),
    };
    this._sa = {
      pos:  gl.getAttribLocation(this._sp, 'a_pos'),
      norm: gl.getAttribLocation(this._sp, 'a_normal_ed'),
      ht:   gl.getAttribLocation(this._sp, 'a_height'),
    };

    // seed program
    this._seedP = mkProg(gl, SEED_VS, SEED_FS);
    this._seedU = {
      matrix: gl.getUniformLocation(this._seedP, 'u_matrix'),
      res:    gl.getUniformLocation(this._seedP, 'u_res'),
    };
    this._seedA = { pos: gl.getAttribLocation(this._seedP, 'a_pos') };

    // JFA program
    this._jfaP = mkProg(gl, JFA_VS, JFA_FS);
    this._jfaU = {
      tex:    gl.getUniformLocation(this._jfaP, 'u_tex'),
      stride: gl.getUniformLocation(this._jfaP, 'u_stride'),
      texel:  gl.getUniformLocation(this._jfaP, 'u_texel'),
    };
    this._jfaA = { pos: gl.getAttribLocation(this._jfaP, 'a_pos') };

    // combined composite program (blur built in)
    this._compP = mkProg(gl, JFA_VS, COMP_FS);
    this._compU = {
      sdf:         gl.getUniformLocation(this._compP, 'u_sdf'),
      shadow:      gl.getUniformLocation(this._compP, 'u_shadow'),
      radius:      gl.getUniformLocation(this._compP, 'u_radius'),
      intensity:   gl.getUniformLocation(this._compP, 'u_intensity'),
      shadowAlpha: gl.getUniformLocation(this._compP, 'u_shadowAlpha'),
      offset:      gl.getUniformLocation(this._compP, 'u_offset'),
      blurStep:    gl.getUniformLocation(this._compP, 'u_blurStep'),
    };
    this._compA = { pos: gl.getAttribLocation(this._compP, 'a_pos') };

    // textures: [0],[1] for JFA ping-pong, [2] for shadow mask
    this._useFloat = !!gl.getExtension('EXT_color_buffer_float');
    this._tex = [
      mkTex(gl, N, this._useFloat),
      mkTex(gl, N, this._useFloat),
      mkTex(gl, N, false),
    ];
    gl.bindTexture(gl.TEXTURE_2D, this._tex[2]);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);

    // FBOs: [0],[1] for JFA, [2] for shadow mask + stencil
    this._fbo = [gl.createFramebuffer(), gl.createFramebuffer(), gl.createFramebuffer()];
    for (let i = 0; i < 3; i++) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo[i]);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this._tex[i], 0);
    }

    this._stencilRB = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, this._stencilRB);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH24_STENCIL8, N, N);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo[2]);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_STENCIL_ATTACHMENT, gl.RENDERBUFFER, this._stencilRB);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this._quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
  }

  /* ── shared tile access ── */
  _src() {
    if (!this._sourceId) {
      const l = this._map.getLayer(this._layerId);
      if (l) this._sourceId = l.source || l.sourceLayer;
    }
    const s = this._map.style;
    return s.tileManagers?.[this._sourceId] || s.sourceCaches?.[this._sourceId] || null;
  }
  _mat(c) {
    try { return this._map.transform.calculatePosMatrix(c); } catch {
      try {
        return this._map.transform.getProjectionData(
          { overscaledTileID: c, applyTerrainMatrix: true })?.mainMatrix;
      } catch { return null; }
    }
  }
  _hBuf(bucket) {
    try {
      const cfg = bucket.programConfigurations?.programConfigurations?.[this._layerId];
      if (!cfg?._buffers) return null;
      for (const b of cfg._buffers)
        if (b.attributes?.some(a => a.name === 'a_height')) return b;
      return null;
    } catch { return null; }
  }

  /* ── render orchestrator ── */
  render(gl) {
    if (this._map.getZoom() < this._minZoom) return;
    const src = this._src(), layer = this._map.getLayer(this._layerId);
    if (!src || !layer) return;
    let coords;
    try { coords = src.getVisibleCoordinates().reverse(); } catch { return; }
    if (!coords.length) return;

    const prevFBO = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const prevVP  = gl.getParameter(gl.VIEWPORT);
    const prevDT  = gl.isEnabled(gl.DEPTH_TEST);
    const prevDM  = gl.getParameter(gl.DEPTH_WRITEMASK);
    const prevBL  = gl.isEnabled(gl.BLEND);
    const prevST  = gl.isEnabled(gl.STENCIL_TEST);
    gl.disable(gl.RASTERIZER_DISCARD);

    const tiles = [];
    for (const coord of coords) {
      let tile, bucket;
      try { tile = src.getTile(coord); bucket = tile?.getBucket(layer); } catch { continue; }
      if (!bucket) continue;
      const m = this._mat(coord);
      if (!m) continue;
      tiles.push({ coord, tile, bucket, m: m instanceof Float32Array ? m : new Float32Array(m) });
    }

    this._shadowPass(gl, tiles);
    this._seedPass(gl, tiles);
    this._jfaPass(gl);
    this._compPass(gl, prevFBO, prevVP);

    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFBO);
    gl.viewport(prevVP[0], prevVP[1], prevVP[2], prevVP[3]);
    if (prevDT) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST);
    gl.depthMask(prevDM);
    if (prevBL) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    if (prevST) gl.enable(gl.STENCIL_TEST); else gl.disable(gl.STENCIL_TEST);
  }

  /* ── 1. shadow mask → FBO[2] with stencil (no overlap) ── */
  _shadowPass(gl, tiles) {
    const N = this._sdfRes;
    gl.viewport(0, 0, N, N);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo[2]);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);

    gl.enable(gl.STENCIL_TEST);
    gl.stencilMask(0xFF);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.stencilFunc(gl.EQUAL, 0, 0xFF);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.INCR);

    gl.useProgram(this._sp);
    gl.uniform1f(this._su.hScale, this._heightScale);

    const S = 12;
    for (const { coord, tile, bucket, m } of tiles) {
      gl.uniformMatrix4fv(this._su.matrix, false, m);
      const zf = Math.pow(2, coord.overscaledZ) / tile.tileSize / 8;
      gl.uniform2f(this._su.shadowOff, this.shadowOffset[0] * zf, -this.shadowOffset[1] * zf);
      const hb = this._hBuf(bucket);
      if (!hb) { gl.disableVertexAttribArray(this._sa.ht); gl.vertexAttrib1f(this._sa.ht, this._height); }
      else gl.enableVertexAttribArray(this._sa.ht);
      gl.enableVertexAttribArray(this._sa.pos);
      gl.enableVertexAttribArray(this._sa.norm);
      bucket.indexBuffer.bind();
      for (const seg of bucket.segments.get()) {
        const off = seg.vertexOffset * S;
        gl.bindBuffer(gl.ARRAY_BUFFER, bucket.layoutVertexBuffer.buffer);
        gl.vertexAttribPointer(this._sa.pos, 2, gl.SHORT, false, S, off);
        gl.vertexAttribPointer(this._sa.norm, 4, gl.SHORT, false, S, off + 4);
        if (hb) { hb.bind(); gl.vertexAttribPointer(this._sa.ht, 1, gl.FLOAT, false, 4, seg.vertexOffset * 4); }
        gl.drawElements(gl.TRIANGLES, seg.primitiveLength * 3, gl.UNSIGNED_SHORT, seg.primitiveOffset * 3 * 2);
      }
    }
    gl.disableVertexAttribArray(this._sa.ht);
    gl.disableVertexAttribArray(this._sa.norm);
    gl.disableVertexAttribArray(this._sa.pos);
    gl.disable(gl.STENCIL_TEST);
  }

  /* ── 2. seed footprints → FBO ── */
  _seedPass(gl, tiles) {
    const N = this._sdfRes;
    gl.viewport(0, 0, N, N);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo[0]);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false); gl.disable(gl.BLEND);
    gl.useProgram(this._seedP);
    gl.uniform2f(this._seedU.res, N, N);

    const S = 12;
    for (const { bucket, m } of tiles) {
      gl.uniformMatrix4fv(this._seedU.matrix, false, m);
      gl.enableVertexAttribArray(this._seedA.pos);
      gl.bindBuffer(gl.ARRAY_BUFFER, bucket.layoutVertexBuffer.buffer);
      bucket.indexBuffer.bind();
      for (const seg of bucket.segments.get()) {
        gl.vertexAttribPointer(this._seedA.pos, 2, gl.SHORT, false, S, seg.vertexOffset * S);
        gl.drawElements(gl.TRIANGLES, seg.primitiveLength * 3, gl.UNSIGNED_SHORT, seg.primitiveOffset * 3 * 2);
      }
    }
    this._readIdx = 0;
  }

  /* ── 3. JFA passes → FBO ping-pong ── */
  _jfaPass(gl) {
    const N = this._sdfRes;
    gl.useProgram(this._jfaP);
    gl.uniform2f(this._jfaU.texel, 1 / N, 1 / N);
    gl.uniform1i(this._jfaU.tex, 0);
    let read = 0, stride = Math.floor(N / 2);
    while (stride >= 1) {
      const write = 1 - read;
      gl.bindFramebuffer(gl.FRAMEBUFFER, this._fbo[write]);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, this._tex[read]);
      gl.uniform1f(this._jfaU.stride, stride);
      gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
      gl.enableVertexAttribArray(this._jfaA.pos);
      gl.vertexAttribPointer(this._jfaA.pos, 2, gl.FLOAT, false, 0, 0);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      read = write;
      stride = Math.floor(stride / 2);
    }
    this._readIdx = read;
  }

  /* ── 4. combined shadow + AO composite → screen ── */
  _compPass(gl, prevFBO, prevVP) {
    gl.viewport(prevVP[0], prevVP[1], prevVP[2], prevVP[3]);
    gl.bindFramebuffer(gl.FRAMEBUFFER, prevFBO);
    gl.useProgram(this._compP);

    const vw = prevVP[2], vh = prevVP[3];
    const N = this._sdfRes;
    const zoom = this._map.getZoom();
    const t = Math.min(Math.max((zoom - this._minZoom) / (this._maxZoom - this._minZoom), 0), 1);
    const rPx = this.aoRadiusMin + t * (this.aoRadiusMax - this.aoRadiusMin);
    gl.uniform1f(this._compU.radius, Math.min(rPx / Math.max(vw, vh), 0.2));
    gl.uniform1f(this._compU.intensity, this.aoIntensity);
    gl.uniform1f(this._compU.shadowAlpha, this.shadowColor[3]);

    const step = this.shadowBlur / N;
    gl.uniform2f(this._compU.blurStep, step, step);

    const bearing = this._map.getBearing() * Math.PI / 180;
    const cos = Math.cos(bearing), sin = Math.sin(bearing);
    const [ox, oy, oz] = this.aoOffset;
    gl.uniform2f(this._compU.offset, (ox * cos - oy * sin) / vw, ((ox * sin + oy * cos) + (oz ?? 0)) / vh);

    gl.uniform1i(this._compU.sdf, 0);
    gl.uniform1i(this._compU.shadow, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this._tex[this._readIdx]);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this._tex[2]);

    gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
    gl.enable(gl.BLEND); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    gl.bindBuffer(gl.ARRAY_BUFFER, this._quad);
    gl.enableVertexAttribArray(this._compA.pos);
    gl.vertexAttribPointer(this._compA.pos, 2, gl.FLOAT, false, 0, 0);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  onRemove(_map, gl) {
    [this._sp, this._seedP, this._jfaP, this._compP].forEach(p => gl.deleteProgram(p));
    this._fbo.forEach(f => gl.deleteFramebuffer(f));
    this._tex.forEach(t => gl.deleteTexture(t));
    gl.deleteRenderbuffer(this._stencilRB);
    gl.deleteBuffer(this._quad);
  }
}

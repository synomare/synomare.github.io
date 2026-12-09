(() => {
  'use strict';

  const VS = `#version 300 es
  layout(location = 0) in vec2 aPos;
  void main() {
    gl_Position = vec4(aPos, 0.0, 1.0);
  }`;

  const NET_LINES = `
  // ---- v6 net lines (shared by the single pass and the full-resolution line pass)
  // v5 drew three infinite straight line families and faded the whole lattice with
  // a soft mask, which read as a printed grid stamped through a blurred window.
  // v6 treats the lattice as a knotted net: every strand segment between two knots
  // has its own slack, weight and survival threshold, so the net frays strand by
  // strand at its edges, opens tears inside, and thickens into knots where it holds.
  float strand(float u, float across, float fam, float presence, float boost, float fw, out float alive) {
    float k = floor(across + 0.5);                 // segment index; changes exactly at knots
    float lane = floor(u);                         // constant across the strand (lines sit at u = n + 0.5)
    float sh = h31(vec3(lane * 1.37, k * 0.91, fam * 17.0 + 3.0));
    float sh2 = fract(sh * 7.13 + 0.31);
    float sag = cos(3.14159265 * (across - k));    // 0 at the knots, 1 mid-span
    float uu = u + sag * (sh - 0.5) * (0.11 + 0.07 * boost);
    float wm = mix(0.72, 1.18, sh2) * (1.0 + 0.18 * boost);
    alive = smoothstep(sh - 0.07, sh + 0.07, presence * 1.16 - 0.05);
    float d = abs(fract(uu) - 0.5);
    return (1.0 - smoothstep(fw * 0.45 * wm, fw * 1.45 * wm, d)) * alive;
  }

  float knotAt(float a, float b, float fa, float fb, float alive) {
    vec2 d = vec2(abs(fract(a) - 0.5) / fa, abs(fract(b) - 0.5) / fb);
    return (1.0 - smoothstep(1.05, 1.75, length(d))) * alive;
  }

  // x = strand coverage, y = knot coverage, z = fine-net coverage. Line widths come
  // from fwidth(), i.e. from the resolution this runs at.
  vec3 netLines(float u0, float u1, float u2, float v0, float v1, float presence, float nearBoost, float tear) {
    float fw0 = clamp(fwidth(u0), 0.012, 0.13);
    float fw1 = clamp(fwidth(u1), 0.012, 0.13);
    float fw2 = clamp(fwidth(u2), 0.012, 0.13);
    float a0, a1, a2;
    float s0 = strand(u0, u1, 0.0, presence, nearBoost, fw0, a0);
    float s1 = strand(u1, u2, 1.0, presence, nearBoost, fw1, a1);
    float s2 = strand(u2, u0, 2.0, presence, nearBoost, fw2, a2);
    float lines = max(s0, max(s1, s2));
    float knot = max(knotAt(u0, u1, fw0, fw1, a0 * a1),
                 max(knotAt(u1, u2, fw1, fw2, a1 * a2),
                     knotAt(u2, u0, fw2, fw0, a2 * a0)));
    float fineAmt = smoothstep(0.18, 0.75, nearBoost) * presence;
    float gw0 = clamp(fwidth(v0), 0.012, 0.16);
    float gw1 = clamp(fwidth(v1), 0.012, 0.16);
    float fine = 0.0;
    if (fineAmt > 0.01) {
      float m0 = 1.0 - smoothstep(gw0 * 0.4, gw0 * 1.2, abs(fract(v0) - 0.5));
      float m1 = 1.0 - smoothstep(gw1 * 0.4, gw1 * 1.2, abs(fract(v1) - 0.5));
      fine = max(m0, m1) * fineAmt * tear;
    }
    return vec3(lines, knot, fine);
  }

  vec4 shadeNet(vec3 net, float presence, float nearBoost, float rim) {
    vec3 crimsonFold = vec3(0.46, 0.05, 0.05);
    vec3 vermilionRidge = vec3(0.84, 0.13, 0.09);
    vec3 knotInk = vec3(0.34, 0.03, 0.03);
    vec3 strandCol = mix(crimsonFold, vermilionRidge, clamp(0.32 + 0.56 * rim + 0.28 * nearBoost, 0.0, 1.0));
    vec3 col = mix(strandCol, vermilionRidge, step(net.x + net.y, net.z * 0.55) * 0.6);
    col = mix(col, knotInk, clamp(net.y * 0.6, 0.0, 1.0));
    float body = presence * smoothstep(0.0, 0.2, presence); // v5 lightness; fraying comes from strand survival
    float strandA = net.x * mix(0.60, 0.94, max(nearBoost, 0.35 * rim));
    float knotA = net.y * 0.82;
    float fineA = net.z * 0.26;
    float alpha = clamp(max(max(strandA, knotA), fineA) * body, 0.0, 0.95);
    return vec4(col, alpha);
  }
`;

  // Continuous fwidth()-AA Plate 26 manifold with restrained footprint and calm smoothed node attractors
  const FS = `#version 300 es
  precision highp float;

  uniform vec2 uRes;
  uniform float uTime;
  uniform float uScroll;
  uniform vec2 uPointer;
  uniform float uPointerActive;
  uniform vec2 uFocus;
  uniform float uFocusActive;
  uniform vec3 uCamRo;
  uniform vec3 uCamTa;
  uniform vec4 uNodeWorld[24];   // v6: packed active slots; .z flag 1 bridge, 2 knot, 3 reading-path knot
  uniform float uNodeWeight[24];
  uniform int uNodeCount;
  uniform float uEdgeQuiet;
  // v6: page scroll in sheet-world units. Every pattern lookup (relief, warp, lattice,
  // tears) is shifted by it, so the net travels with the text instead of the text
  // sliding over a screen-fixed net. Attractor positions stay in screen space.
  uniform float uPageOff;
  uniform float uSpineAmt;
  uniform float uSpineThin;
  uniform float uPullMax;         // upper bound of the summed node pulls (for culling)

#ifdef GEO_PASS
  // geometry pass (low resolution): lattice coordinates + shading inputs
  layout(location = 0) out vec4 oG0;   // u0, u1, u2, presence
  layout(location = 1) out vec4 oG1;   // v0, v1, nearBoost, rim
  layout(location = 2) out vec4 oG2;   // tear
#else
  out vec4 outColor;
#endif

  float h31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float vn(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(h31(i), h31(i + vec3(1.0, 0.0, 0.0)), f.x),
          mix(h31(i + vec3(0.0, 1.0, 0.0)), h31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
      mix(mix(h31(i + vec3(0.0, 0.0, 1.0)), h31(i + vec3(1.0, 0.0, 1.0)), f.x),
          mix(h31(i + vec3(0.0, 1.0, 1.0)), h31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y),
      f.z
    );
  }

  float fbm(vec3 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 3; i++) {
      v += a * vn(p);
      p = p * 2.04 + vec3(1.7, 9.2, 4.3);
      a *= 0.5;
    }
    return v;
  }

  // v6 perf: per-pixel list of the nodes whose pull on this ray is non-negligible
  // (> 1e-8 in z). Filled once per pixel in prepareRay(); the march then evaluates
  // only these instead of every node at every step.
  int gRel[24];
  int gNRel = 0;

  float sheetZ(vec2 xy) {
    float drift = uTime * 0.014;
    vec2 pg = xy - vec2(0.0, uPageOff);
    float wave = (fbm(vec3(pg * 0.42, drift)) - 0.5) * 1.08
               + 0.18 * sin(pg.x * 0.82 - pg.y * 0.64 + uTime * 0.045)
               + 0.12 * cos(pg.y * 1.08 + uTime * 0.032);
    // screen-y slope fades to 0 by the recital (it would re-shape the relief under
    // a page point as it scrolls, making the lattice crawl against the text)
    // flatter relief in the recital: less depth variation means every part of the net
    // moves at the same screen speed as the text (no perspective crawl while scrolling)
    wave *= mix(1.0, 0.4, smoothstep(0.3, 0.9, uScroll));
    float tilt = 0.16 * xy.x + 0.08 * xy.y * max(0.0, 1.0 - 1.8 * uScroll);

    float pulls = 0.0;
    for (int k = 0; k < 24; k++) {
      if (k >= gNRel) break;
      int i = gRel[k];
      float wt = uNodeWeight[i];
      vec2 dv = xy - uNodeWorld[i].xy;
      float rad = max(0.32, uNodeWorld[i].w);
      pulls += wt * 0.52 * exp(-dot(dv, dv) / (rad * rad * 1.75));
    }
    return 0.18 + tilt + wave + pulls;
  }

  vec3 sheetNormal(vec2 xy) {
    float e = 0.020;
    float dx = (sheetZ(xy + vec2(e, 0.0)) - sheetZ(xy - vec2(e, 0.0))) / (2.0 * e);
    float dy = (sheetZ(xy + vec2(0.0, e)) - sheetZ(xy - vec2(0.0, e))) / (2.0 * e);
    return normalize(vec3(-dx, -dy, 1.0));
  }

  const vec3 D0 = normalize(vec3(0.62, 0.58, 0.52));
  const vec3 D1 = normalize(vec3(-0.62, 0.58, 0.52));
  const vec3 D2 = normalize(vec3(0.0, -0.78, 0.62));

${NET_LINES}

  // lattice coordinates on the sheet (smooth fields: safe to compute at low resolution
  // and interpolate; the lines themselves are drawn later at full resolution)
  void netCoords(vec3 pos, float presence, out float u0, out float u1, out float u2,
                 out float v0, out float v1, out float nearBoost, out float tear) {
    vec3 pg = pos - vec3(0.0, uPageOff, 0.0);
    vec3 w = (vec3(
      fbm(pg * 0.70 + uTime * 0.012),
      fbm(pg * 0.70 + 7.1),
      fbm(pg * 0.70 + 13.7)
    ) - 0.5) * 0.58;

    nearBoost = 0.0;
    vec2 swirl = vec2(0.0);
    for (int i = 0; i < 24; i++) {
      if (i >= uNodeCount) break;
      float wt = clamp(uNodeWeight[i], 0.0, 1.25);
      if (wt <= 0.01 || uNodeWorld[i].z > 1.5) continue;
      vec2 dv = pos.xy - uNodeWorld[i].xy;
      float rad = max(0.32, uNodeWorld[i].w);
      float env = exp(-dot(dv, dv) / (rad * rad * 1.35));
      nearBoost = max(nearBoost, env * wt);
      swirl += (-dv * 0.16 + vec2(-dv.y, dv.x) * 0.10) * env * wt;
    }

    vec3 q = pg + w + vec3(swirl, 0.10 * nearBoost);
    float f = mix(10.2, 12.2, uScroll);
    u0 = dot(q, D0) * f;
    u1 = dot(q, D1) * f;
    u2 = dot(q, D2) * f;

    // a finer second net, slightly rotated, that only lives where the net is pulled
    // tight (near cards / enlarged glyphs) — the two meshes slide across each other
    vec3 q2 = q + vec3(0.37, -0.21, 0.0) + w * 0.6;
    float g = f * 1.9;
    v0 = dot(q2, normalize(vec3(0.80, 0.30, 0.52))) * g;
    v1 = dot(q2, normalize(vec3(-0.30, 0.82, 0.48))) * g;
    float fineAmt = smoothstep(0.18, 0.75, nearBoost) * presence;
    tear = fineAmt > 0.005 ? smoothstep(0.38, 0.62, vn(vec3(q2.xy * 3.1, 4.0 + uTime * 0.02))) : 0.0;
  }

  float sdSeg2D(vec2 p, vec2 a, vec2 b) {
    vec2 pa = p - a;
    vec2 ba = b - a;
    float h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-5), 0.0, 1.0);
    return length(pa - ba * h);
  }

  // ---- v6 perf: exact culling --------------------------------------------------
  // The raymarch (64 steps x relief + node loop) is the whole cost. Most pixels can
  // never show net, so before marching we bound where the hit point can be and skip
  // the pixel if no mask (spine, node knots, reading path, bridges) can reach it.
  // Every bound below is conservative, so no pixel that could draw is ever skipped.
  float segSegDist(vec2 a, vec2 b, vec2 c, vec2 d) {
    vec2 r = b - a, q = d - c;
    float den = r.x * q.y - r.y * q.x;
    if (abs(den) > 1e-7) {
      vec2 ca = c - a;
      float ta = (ca.x * q.y - ca.y * q.x) / den;
      float tc = (ca.x * r.y - ca.y * r.x) / den;
      if (ta >= 0.0 && ta <= 1.0 && tc >= 0.0 && tc <= 1.0) return 0.0;
    }
    return min(min(sdSeg2D(a, c, d), sdSeg2D(b, c, d)), min(sdSeg2D(c, a, b), sdSeg2D(d, a, b)));
  }

  bool prepareRay(vec3 ro, vec3 rd, float tStart, out float tA) {
    // The relief is  z = 0.18 + tilt(x,y) + wave + pulls  where the tilt is an exact
    // plane. Along the ray, (pos.z - plane) = c0 + c1*t, and at the hit that equals
    // wave + pulls, which is bounded: wave in [-0.84, 0.705] * flattening, pulls in
    // [0, uPullMax]. Solving for t gives the stretch of ray the hit can lie on.
    float G = max(0.0, 1.0 - 1.8 * uScroll);
    float F = mix(1.0, 0.4, smoothstep(0.3, 0.9, uScroll));
    float c0 = ro.z - 0.18 - 0.16 * ro.x - 0.08 * G * ro.y;
    float c1 = min(rd.z - 0.16 * rd.x - 0.08 * G * rd.y, -1e-4);
    float hi = 0.705 * F + uPullMax + 0.02;
    float lo = -0.84 * F - 0.30;                    // incl. the march's max overshoot
    float tB = clamp((lo - c0) / c1, tStart, 6.8);
    // pass 1: global pull bound -> widest stretch of ray; collect nodes that matter there
    float tA0 = clamp((hi - c0) / c1, tStart, 6.8);
    vec2 A0 = (ro + rd * tA0).xy;
    vec2 B0 = (ro + rd * tB).xy;
    gNRel = 0;
    float pLoc = 0.0;
    for (int i = 0; i < 24; i++) {
      if (i >= uNodeCount) break;
      float wt = uNodeWeight[i];
      if (wt <= 0.01 || uNodeWorld[i].z > 1.5) continue;   // same filter as the relief
      float rad = max(0.32, uNodeWorld[i].w);
      float dm = sdSeg2D(uNodeWorld[i].xy, A0, B0);
      float g = wt * 0.52 * exp(-dm * dm / (rad * rad * 1.75));
      if (g > 1e-8) { gRel[gNRel] = i; gNRel++; pLoc += g; }
    }
    // pass 2: this pixel's own pull bound -> tighter stretch of ray for the cull tests
    tA = clamp((0.705 * F + pLoc + 0.02 - c0) / c1, tStart, 6.8);
    vec2 A = (ro + rd * tA).xy;
    vec2 B = B0;
    // organic displacement of the mask lookup: each axis in [-0.24, 0.18] -> radius 0.34
    float slack = 0.36;
    float scrollBlend = smoothstep(0.24, 0.68, uScroll);

    if (uSpineAmt > 0.0) {
      float spineOuter = mix(mix(1.10, 0.94, scrollBlend), 0.44, uSpineThin);
      if (segSegDist(A, B, uNodeWorld[0].xy, uNodeWorld[1].xy) < spineOuter + slack) return true;
    }
    for (int i = 0; i < 24; i++) {
      if (i >= uNodeCount) break;
      float wt = uNodeWeight[i];
      if (wt <= 0.01) continue;
      float rad = max(0.28, uNodeWorld[i].w);
      if (sdSeg2D(uNodeWorld[i].xy, A, B) < rad * 1.25 + slack) return true;
      if (uNodeWorld[i].z > 2.5 && i + 1 < uNodeCount && uNodeWorld[i + 1].z > 2.5 && uNodeWeight[i + 1] > 0.0) {
        if (segSegDist(A, B, uNodeWorld[i].xy, uNodeWorld[i + 1].xy) < 0.27 + slack) return true;
      }
      if (scrollBlend > 0.15 && uNodeWorld[i].z > 0.5 && uNodeWorld[i].z < 1.5) {
        if (segSegDist(A, B, vec2(uNodeWorld[1].x, uNodeWorld[i].y), uNodeWorld[i].xy) < 0.46 + slack) return true;
      }
    }
    return false;
  }

  vec4 renderMesh(vec2 p, vec2 fragNorm) {
    vec3 ro = uCamRo;
    vec3 ta = uCamTa;
    vec3 ww = normalize(ta - ro);
    vec3 uu = normalize(cross(ww, vec3(0.0, 1.0, 0.0)));
    vec3 vv = cross(uu, ww);
    vec3 rd = normalize(p.x * uu + p.y * vv + 1.48 * ww);

    float tStart = max(0.4, (1.85 - ro.z) / min(rd.z, -0.25));
    float tA;   // tight per-pixel bound, used for culling only: starting the march there
                // changes which sample lands on steep ridges, i.e. changes the look
    if (!prepareRay(ro, rd, tStart, tA)) return vec4(0.0);
    float t = tStart;
    vec3 hitP = ro + rd * t;
    for (int i = 0; i < 64; i++) {
      vec3 pos = ro + rd * t;
      float d = pos.z - sheetZ(pos.xy);
      if (d < 0.004) {
        hitP = pos;
        break;
      }
      t += clamp(d * 0.48, 0.014, 0.22);
      hitP = pos;
      if (t > 6.8) break;
    }

    float scrollBlend = smoothstep(0.24, 0.68, uScroll);
    vec2 hitPg = hitP.xy - vec2(0.0, uPageOff);
    vec2 organicP = hitP.xy + (vec2(
      fbm(vec3(hitPg * 0.68, uTime * 0.010)),
      fbm(vec3(hitPg * 0.68 + 5.3, uTime * 0.010))
    ) - 0.5) * 0.48;

    float segD = sdSeg2D(organicP, uNodeWorld[0].xy, uNodeWorld[1].xy);
    float spineWidth = mix(mix(0.42, 0.34, scrollBlend), 0.10, uSpineThin);
    float spineOuter = mix(mix(1.10, 0.94, scrollBlend), 0.44, uSpineThin);
    float spineField = (1.0 - smoothstep(spineWidth, spineOuter, segD)) * uSpineAmt;

    float nodeField = 0.0;
    for (int i = 0; i < 24; i++) {
      if (i >= uNodeCount) break;
      float wt = clamp(uNodeWeight[i], 0.0, 1.35);
      if (wt <= 0.01) continue;
      float rad = max(0.28, uNodeWorld[i].w);
      float nd = length(organicP - uNodeWorld[i].xy);
      float localMask = (1.0 - smoothstep(rad * 0.45, rad * 1.25, nd)) * clamp(wt, 0.0, 1.08);
      nodeField = max(nodeField, localMask);

      // reading path: consecutive path knots (start -> end of a stage -> next start)
      // are joined by a thin frayed strand of net laid across the text
      if (uNodeWorld[i].z > 2.5 && i + 1 < uNodeCount && uNodeWorld[i + 1].z > 2.5) {
        float pd = sdSeg2D(organicP, uNodeWorld[i].xy, uNodeWorld[i + 1].xy);
        float pw = min(wt, clamp(uNodeWeight[i + 1], 0.0, 1.35));
        nodeField = max(nodeField, (1.0 - smoothstep(0.05, 0.27, pd)) * clamp(pw * 1.1, 0.0, 1.0) * 0.78);
      }

      if (scrollBlend > 0.15 && uNodeWorld[i].z > 0.5 && uNodeWorld[i].z < 1.5) {
        float bridgeD = sdSeg2D(organicP, vec2(uNodeWorld[1].x, uNodeWorld[i].y), uNodeWorld[i].xy);
        float bridgeMask = (1.0 - smoothstep(0.14, 0.46, bridgeD)) * 0.82 * scrollBlend * clamp(wt, 0.0, 1.0);
        nodeField = max(nodeField, bridgeMask);
      }
    }

    float presence = clamp(max(spineField * mix(0.92, 0.88, scrollBlend), nodeField), 0.0, 1.0);
    // slow tears through the body of the net, so the interior is not a uniform fill
    // v6 perf: tear can raise presence by at most 1.06x, so anything that cannot reach
    // the 0.015 cut-off is dropped before paying for the tear noise (identical result)
    if (presence <= 0.015 / 1.06) return vec4(0.0);
    float tearN = fbm(vec3(hitPg * 1.25 + 11.0, uTime * 0.008));
    presence *= mix(0.62, 1.06, smoothstep(0.30, 0.60, tearN));
    if (presence <= 0.015) return vec4(0.0);

    float nearBoost, u0, u1, u2, v0, v1, tear;
    netCoords(hitP, presence, u0, u1, u2, v0, v1, nearBoost, tear);
#ifdef GEO_PASS
    vec3 n = sheetNormal(hitP.xy);
    float rim = pow(clamp(1.0 - abs(dot(n, -rd)), 0.0, 1.0), 1.25);
    oG0 = vec4(u0, u1, u2, presence);
    oG1 = vec4(v0, v1, nearBoost, rim);
    oG2 = vec4(tear, 0.0, 0.0, 1.0);
    return vec4(0.0);
#else
    vec3 net = netLines(u0, u1, u2, v0, v1, presence, nearBoost, tear);
    float cover = max(net.x, max(net.y, net.z * 0.55));
    if (cover <= 0.002) return vec4(0.0);
    vec3 n = sheetNormal(hitP.xy);
    float rim = pow(clamp(1.0 - abs(dot(n, -rd)), 0.0, 1.0), 1.25);
    return shadeNet(net, presence, nearBoost, rim);
#endif
  }

  void main() {
    vec2 p = (gl_FragCoord.xy * 2.0 - uRes) / max(uRes.y, 1.0);
    vec2 fragNorm = (gl_FragCoord.xy / max(uRes, vec2(1.0))) * 2.0 - 1.0;
#ifdef GEO_PASS
    oG0 = vec4(0.0); oG1 = vec4(0.0); oG2 = vec4(0.0);   // empty unless the net is here
    renderMesh(p, fragNorm);
#else
    outColor = renderMesh(p, fragNorm);
#endif
  }`;

  // Full-resolution line pass: interpolates the low-resolution lattice coordinates
  // (only from texels where the net exists) and draws strands, knots and the fine net
  // with screen-resolution fwidth() anti-aliasing, so lines are crisp at any DPR.
  const FS_LINE = `#version 300 es
  precision highp float;
  uniform sampler2D uG0;
  uniform sampler2D uG1;
  uniform sampler2D uG2;
  uniform vec2 uGeoRes;
  uniform vec2 uFullRes;
  out vec4 outColor;

  float h31(vec3 p) {
    p = fract(p * 0.1031);
    p += dot(p, p.yzx + 33.33);
    return fract((p.x + p.y) * p.z);
  }
${NET_LINES}
  void main() {
    vec2 g = gl_FragCoord.xy * (uGeoRes / uFullRes) - 0.5;
    vec2 fl = floor(g);
    vec2 f = g - fl;
    ivec2 b = ivec2(fl);
    ivec2 mx = ivec2(uGeoRes) - 1;
    vec4 s0 = vec4(0.0), s1 = vec4(0.0), s2 = vec4(0.0);
    float wsum = 0.0, pres = 0.0;
    for (int k = 0; k < 4; k++) {
      ivec2 o = ivec2(k & 1, k >> 1);
      ivec2 ic = clamp(b + o, ivec2(0), mx);
      vec4 t0 = texelFetch(uG0, ic, 0);
      float w = (o.x == 1 ? f.x : 1.0 - f.x) * (o.y == 1 ? f.y : 1.0 - f.y);
      pres += w * t0.w;                       // empty texels fade the net out
      if (t0.w > 0.0) {
        s0 += w * t0;
        s1 += w * texelFetch(uG1, ic, 0);
        s2 += w * texelFetch(uG2, ic, 0);
        wsum += w;
      }
    }
    float inv = wsum > 0.0 ? 1.0 / wsum : 0.0;
    s0 *= inv; s1 *= inv; s2 *= inv;
    vec3 net = netLines(s0.x, s0.y, s0.z, s1.x, s1.y, pres, s1.z, s2.x);
    outColor = shadeNet(net, pres, s1.z, s1.w);
  }`;

  function compileShader(gl, type, src) {
    const sh = gl.createShader(type);
    gl.shaderSource(sh, src);
    gl.compileShader(sh);
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
      console.warn('[SynomareMeshShader] shader compile error:', gl.getShaderInfoLog(sh));
      gl.deleteShader(sh);
      return null;
    }
    return sh;
  }

  function createProgram(gl, vsSrc, fsSrc) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, vsSrc);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSrc);
    if (!vs || !fs) return null;
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn('[SynomareMeshShader] program link error:', gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return null;
    }
    return prog;
  }

  function norm3(v) {
    const l = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / l, v[1] / l, v[2] / l];
  }

  function cross3(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0]
    ];
  }

  // Pre-allocated scratch buffers for zero-GC ribbon tessellation
  const _MAX_RIB = 32;
  const _rU = new Float32Array(_MAX_RIB);
  const _rPx = new Float32Array(_MAX_RIB);
  const _rPy = new Float32Array(_MAX_RIB);
  const _rLx = new Float32Array(_MAX_RIB);
  const _rLy = new Float32Array(_MAX_RIB);
  const _rRx = new Float32Array(_MAX_RIB);
  const _rRy = new Float32Array(_MAX_RIB);

  // Normalized RGB palettes matching Canvas2D thread colors exactly
  const _PALETTES_RGB = [
    [182 / 255, 24 / 255, 21 / 255],  // 0: root
    [196 / 255, 31 / 255, 31 / 255],  // 1: bridge ply1 / field
    [138 / 255, 16 / 255, 16 / 255],  // 2: bridge ply2 / band2
    [204 / 255, 30 / 255, 24 / 255],  // 3: band1
  ];

  // Lightweight WebGL2 ribbon batcher for #meshForeCanvas: renders the exact same
  // tapered Catmull-Rom ribbons and destination-out crossing halos directly as GPU
  // triangle strips (6 draw calls/frame instead of Canvas2D CPU polygon tessellation).
  const FORE_VS = `#version 300 es
  layout(location = 0) in vec2 aPos;
  layout(location = 1) in vec4 aCol;
  uniform vec2 uRes;
  out vec4 vCol;
  void main() {
    vec2 ndc = (aPos / uRes) * vec2(2.0, -2.0) + vec2(-1.0, 1.0);
    gl_Position = vec4(ndc, 0.0, 1.0);
    vCol = aCol;
  }`;

  const FORE_FS = `#version 300 es
  precision mediump float;
  in vec4 vCol;
  out vec4 outColor;
  void main() {
    outColor = vec4(vCol.rgb * vCol.a, vCol.a);
  }`;

  class ForeGLRenderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        premultipliedAlpha: true,
        powerPreference: 'high-performance'
      });
      if (!gl) { this.ok = false; return; }
      const prog = createProgram(gl, FORE_VS, FORE_FS);
      if (!prog) { this.ok = false; return; }
      this.gl = gl;
      this.prog = prog;
      this.uRes = gl.getUniformLocation(prog, 'uRes');
      this.vao = gl.createVertexArray();
      this.vbo = gl.createBuffer();
      this.capVerts = 65536;
      this.buf = new ArrayBuffer(this.capVerts * 12);
      this.f32 = new Float32Array(this.buf);
      this.u32 = new Uint32Array(this.buf);
      this.count = 0;
      this.passStart = 0;
      this.passes = [];

      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.buf.byteLength, gl.STREAM_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 12, 0);
      gl.enableVertexAttribArray(1);
      gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 12, 8);
      gl.bindVertexArray(null);
      gl.enable(gl.BLEND);
      this.ok = true;
    }

    ensure(extraVerts) {
      if (this.count + extraVerts <= this.capVerts) return;
      while (this.capVerts < this.count + extraVerts) this.capVerts *= 2;
      const nextBuf = new ArrayBuffer(this.capVerts * 12);
      const nextF32 = new Float32Array(nextBuf);
      nextF32.set(this.f32.subarray(0, this.count * 3));
      this.buf = nextBuf;
      this.f32 = nextF32;
      this.u32 = new Uint32Array(nextBuf);
      const gl = this.gl;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, this.buf.byteLength, gl.STREAM_DRAW);
    }

    begin(cssW, cssH, dpr) {
      const gl = this.gl;
      const rw = Math.round(cssW * dpr), rh = Math.round(cssH * dpr);
      if (this.canvas.width !== rw || this.canvas.height !== rh) {
        this.canvas.width = rw;
        this.canvas.height = rh;
      }
      this.cssW = cssW;
      this.cssH = cssH;
      gl.viewport(0, 0, rw, rh);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      this.count = 0;
      this.passStart = 0;
      this.passes.length = 0;
    }

    pushRibbon(pts, u0, u1, progress, wStart, wMid, wEnd, extra, r, g, b, a, segCap) {
      if (progress < 0.02 || a < 0.01 || u1 - u0 < 0.004) return;
      const nPts = pts.length - 1;
      if (nPts <= 0) return;
      const span = Math.max(0.001, u1 - u0);
      const cap = segCap || 18;
      const n = Math.min(_MAX_RIB - 1, Math.min(cap, Math.max(3, Math.ceil(cap * span))));
      const invN = 1 / n;
      for (let i = 0; i <= n; i++) {
        const u = u0 + span * (i * invN);
        _rU[i] = u;
        const scaled = u <= 0 ? 0 : (u >= 1 ? nPts - 1e-4 : u * nPts);
        const idx = scaled | 0;
        const f = scaled - idx;
        const p0 = pts[idx > 0 ? idx - 1 : 0];
        const p1 = pts[idx];
        const p2 = pts[idx < nPts ? idx + 1 : nPts];
        const p3 = pts[idx + 2 <= nPts ? idx + 2 : nPts];
        const f2 = f * f;
        const f3 = f2 * f;
        _rPx[i] = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * f + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * f2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * f3);
        _rPy[i] = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * f + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * f2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * f3);
      }
      const tailDenom = Math.max(0.06, 0.16 * progress);
      for (let i = 0; i <= n; i++) {
        const ia = i > 0 ? i - 1 : 0;
        const ib = i < n ? i + 1 : n;
        let tx = _rPx[ib] - _rPx[ia];
        let ty = _rPy[ib] - _rPy[ia];
        const tl = Math.hypot(tx, ty) || 1;
        tx /= tl; ty /= tl;
        const u = _rU[i];
        const head = u < 0.08 ? u * 12.5 : 1;
        const tail = (progress - u) / tailDenom;
        const taper = head < tail ? head : (tail < 1 ? tail : 1);
        const w = (taper > 0 ? widthAt(u, wStart, wMid, wEnd) * taper : 0) * 0.5 + extra;
        _rLx[i] = _rPx[i] - ty * w;
        _rLy[i] = _rPy[i] + tx * w;
        _rRx[i] = _rPx[i] + ty * w;
        _rRy[i] = _rPy[i] - tx * w;
      }
      const stitch = this.count > this.passStart ? 2 : 0;
      const verts = stitch + (n + 1) * 2;
      this.ensure(verts);
      const f32 = this.f32;
      const u32 = this.u32;
      const r8 = (r * 255 + 0.5) | 0;
      const g8 = (g * 255 + 0.5) | 0;
      const b8 = (b * 255 + 0.5) | 0;
      const a8 = Math.min(255, Math.max(0, (a * 255 + 0.5) | 0));
      const col32 = ((a8 << 24) | (b8 << 16) | (g8 << 8) | r8) >>> 0;
      let o = this.count * 3;
      if (stitch) {
        f32[o] = f32[o - 3]; f32[o + 1] = f32[o - 2]; u32[o + 2] = u32[o - 1]; o += 3;
        f32[o] = _rLx[0]; f32[o + 1] = _rLy[0]; u32[o + 2] = col32; o += 3;
      }
      for (let i = 0; i <= n; i++) {
        f32[o] = _rLx[i]; f32[o + 1] = _rLy[i]; u32[o + 2] = col32; o += 3;
        f32[o] = _rRx[i]; f32[o + 1] = _rRy[i]; u32[o + 2] = col32; o += 3;
      }
      this.count += verts;
    }

    pushCircle(cx, cy, rad, r, g, b, a) {
      const segs = 10;
      const stitch = this.count > this.passStart ? 2 : 0;
      const verts = stitch + (segs + 1) * 2;
      this.ensure(verts);
      const f32 = this.f32;
      const u32 = this.u32;
      const r8 = (r * 255 + 0.5) | 0;
      const g8 = (g * 255 + 0.5) | 0;
      const b8 = (b * 255 + 0.5) | 0;
      const a8 = Math.min(255, Math.max(0, (a * 255 + 0.5) | 0));
      const col32 = ((a8 << 24) | (b8 << 16) | (g8 << 8) | r8) >>> 0;
      let o = this.count * 3;
      if (stitch) {
        f32[o] = f32[o - 3]; f32[o + 1] = f32[o - 2]; u32[o + 2] = u32[o - 1]; o += 3;
        f32[o] = cx; f32[o + 1] = cy; u32[o + 2] = col32; o += 3;
      }
      for (let i = 0; i <= segs; i++) {
        const ang = (i / segs) * Math.PI * 2;
        f32[o] = cx; f32[o + 1] = cy; u32[o + 2] = col32; o += 3;
        f32[o] = cx + Math.cos(ang) * rad; f32[o + 1] = cy + Math.sin(ang) * rad; u32[o + 2] = col32; o += 3;
      }
      this.count += verts;
    }

    flush(destOut) {
      const n = this.count - this.passStart;
      if (n === 0) return;
      this.passes.push({ start: this.passStart, count: n, destOut: !!destOut });
      this.passStart = this.count;
    }

    commit() {
      if (this.count === 0 || this.passes.length === 0) return;
      const gl = this.gl;
      gl.useProgram(this.prog);
      gl.uniform2f(this.uRes, this.cssW, this.cssH);
      gl.bindVertexArray(this.vao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      // Single upload for all passes (orphans buffer to avoid D3D11/ANGLE stalls)
      gl.bufferData(gl.ARRAY_BUFFER, this.count * 12, gl.STREAM_DRAW);
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.f32.subarray(0, this.count * 3));
      let lastDestOut = null;
      for (let i = 0; i < this.passes.length; i++) {
        const p = this.passes[i];
        if (p.destOut !== lastDestOut) {
          if (p.destOut) gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
          else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
          lastDestOut = p.destOut;
        }
        gl.drawArrays(gl.TRIANGLE_STRIP, p.start, p.count);
      }
    }
  }

  // Pre-computed CSS color table (4 thread palettes x 10 alpha steps) for zero-alloc batched fills
  const _PALETTES = ['182, 24, 21', '196, 31, 31', '138, 16, 16', '204, 30, 24'];
  const _ALPHA_BINS = 10;
  const _COLOR_TABLE = [];
  for (let c = 0; c < _PALETTES.length; c++) {
    for (let b = 0; b < _ALPHA_BINS; b++) {
      _COLOR_TABLE.push(`rgba(${_PALETTES[c]}, ${((b + 1) / _ALPHA_BINS).toFixed(2)})`);
    }
  }

  function createBucketPool() {
    const pool = new Array(_PALETTES.length * _ALPHA_BINS);
    for (let i = 0; i < pool.length; i++) pool[i] = [];
    return pool;
  }

  function pushBucket(pool, colorIdx, alpha, pts, from, to, p, wStart, wMid, wEnd) {
    if (p < 0.02 || alpha < 0.01 || to - from < 0.004) return;
    let bin = Math.round(alpha * _ALPHA_BINS) - 1;
    if (bin < 0) bin = 0;
    else if (bin >= _ALPHA_BINS) bin = _ALPHA_BINS - 1;
    pool[colorIdx * _ALPHA_BINS + bin].push(pts, from, to, p, wStart, wMid, wEnd);
  }

  function flushBuckets(ctx, pool, maxSegs) {
    for (let idx = 0; idx < pool.length; idx++) {
      const list = pool[idx];
      const len = list.length;
      if (len === 0) continue;
      ctx.fillStyle = _COLOR_TABLE[idx];
      ctx.beginPath();
      for (let i = 0; i < len; i += 7) {
        appendRibbonPath(ctx, list[i], list[i + 1], list[i + 2], list[i + 3], list[i + 4], list[i + 5], list[i + 6], 0.18, maxSegs);
      }
      ctx.fill();
      list.length = 0;
    }
  }

  // v6 ribbon: the strand is one filled, tapered polygon instead of 18 separately
  // stroked segments (whose overlapping round caps beaded at every joint).
  function widthAt(u, wStart, wMid, wEnd) {
    return u < 0.5 ? wStart + (wMid - wStart) * (u * 2) : wMid + (wEnd - wMid) * ((u - 0.5) * 2);
  }

  function appendRibbonPath(ctx, pts, u0, u1, progress, wStart, wMid, wEnd, extra, segCap) {
    const nPts = pts.length - 1;
    if (nPts <= 0) return false;
    const span = Math.max(0.001, u1 - u0);
    const cap = segCap || 18;
    const n = Math.min(_MAX_RIB - 1, Math.min(cap, Math.max(3, Math.ceil(cap * span))));
    const invN = 1 / n;
    for (let i = 0; i <= n; i++) {
      const u = u0 + span * (i * invN);
      _rU[i] = u;
      const scaled = u <= 0 ? 0 : (u >= 1 ? nPts - 1e-4 : u * nPts);
      const idx = scaled | 0;
      const f = scaled - idx;
      const p0 = pts[idx > 0 ? idx - 1 : 0];
      const p1 = pts[idx];
      const p2 = pts[idx < nPts ? idx + 1 : nPts];
      const p3 = pts[idx + 2 <= nPts ? idx + 2 : nPts];
      const f2 = f * f;
      const f3 = f2 * f;
      _rPx[i] = 0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * f + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * f2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * f3);
      _rPy[i] = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * f + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * f2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * f3);
    }
    const tailDenom = Math.max(0.06, 0.16 * progress);
    for (let i = 0; i <= n; i++) {
      const ia = i > 0 ? i - 1 : 0;
      const ib = i < n ? i + 1 : n;
      let tx = _rPx[ib] - _rPx[ia];
      let ty = _rPy[ib] - _rPy[ia];
      const tl = Math.hypot(tx, ty) || 1;
      tx /= tl; ty /= tl;
      const u = _rU[i];
      const head = u < 0.08 ? u * 12.5 : 1;
      const tail = (progress - u) / tailDenom;
      const taper = head < tail ? head : (tail < 1 ? tail : 1);
      const w = (taper > 0 ? widthAt(u, wStart, wMid, wEnd) * taper : 0) * 0.5 + extra;
      _rLx[i] = _rPx[i] - ty * w;
      _rLy[i] = _rPy[i] + tx * w;
      _rRx[i] = _rPx[i] + ty * w;
      _rRy[i] = _rPy[i] - tx * w;
    }
    ctx.moveTo(_rLx[0], _rLy[0]);
    for (let i = 1; i <= n; i++) ctx.lineTo(_rLx[i], _rLy[i]);
    for (let i = n; i >= 0; i--) ctx.lineTo(_rRx[i], _rRy[i]);
    ctx.closePath();
    return true;
  }

  function drawRibbon(ctx, pts, progress, wStart, wMid, wEnd, rgb, alpha, opts) {
    const p = Math.max(0, Math.min(1, progress));
    if (p < 0.02 || alpha < 0.01) return;
    const from = opts && typeof opts.from === 'number' ? opts.from : 0;
    const to = Math.min(p, opts && typeof opts.to === 'number' ? opts.to : 1);
    if (to - from < 0.004) return;
    if (opts && opts.halo) {
      ctx.globalCompositeOperation = 'destination-out';
      ctx.fillStyle = 'rgba(0,0,0,0.92)';
      ctx.beginPath();
      appendRibbonPath(ctx, pts, Math.max(0, from + 0.01), Math.min(to, p) - 0.01, p, wStart, wMid, wEnd, opts.halo);
      ctx.fill();
      ctx.globalCompositeOperation = 'source-over';
    }
    ctx.fillStyle = `rgba(${rgb}, ${alpha.toFixed(3)})`;
    ctx.beginPath();
    appendRibbonPath(ctx, pts, from, to, p, wStart, wMid, wEnd, 0.18);
    ctx.fill();
  }

  // kept for the field filaments: same call shape as v5
  function drawTaperedOrganicSpline(ctx, pts, progress, wStart, wMid, wEnd, rgb, baseAlpha) {
    drawRibbon(ctx, pts, progress, wStart, wMid, wEnd, rgb, baseAlpha);
  }

  // point on a glyph's (tilted, slightly irregular) wrap ellipse
  function wrapPoint(g, rx, ry, tilt, th, wob) {
    const r = 1 + wob * Math.sin(th * 3 + g.id * 0.7);
    const ex = Math.cos(th) * rx * r, ey = Math.sin(th) * ry * r;
    const c = Math.cos(tilt), s = Math.sin(tilt);
    return [g.x + ex * c - ey * s, g.y + ex * s + ey * c];
  }

  // where the line from a glyph's centre toward (tx,ty) leaves its wrap ellipse
  function edgeToward(g, tx, ty, rx, ry) {
    const dx = tx - g.x, dy = ty - g.y;
    const th = Math.atan2(dy / ry, dx / rx);
    return [g.x + Math.cos(th) * rx, g.y + Math.sin(th) * ry];
  }

  const PIN_SLOT_NAMES = ['hello', 'works', 'gallery', 'notes', 'profile'];

  class SynomareMeshShader {
    constructor(canvas, foreCanvas) {
      this.canvas = canvas;
      this.foreCanvas = foreCanvas || null;
      this.foreGL = null;
      this.foreCtx = null;
      if (this.foreCanvas) {
        const fgl = new ForeGLRenderer(this.foreCanvas);
        if (fgl.ok) this.foreGL = fgl;
        else this.foreCtx = this.foreCanvas.getContext('2d');
      }
      this.usingWebGL2 = false;
      this.fallback = null;
      this.raf = null;
      this.running = false;
      this.reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      this.start = performance.now();

      this.scrollTarget = 0;
      this.scroll = 0;
      this.pointer = { x: 0, y: 0, targetX: 0, targetY: 0, active: 0, clientX: -999, clientY: -999 };
      this.focus = { x: 0, y: 0, targetX: 0, targetY: 0, active: 0, card: null };
      this.fieldAnchors = [];
      this.activeGlyphs = [];
      this.spineX = null;

      this.dpr = 1;
      this.w = 0;
      this.h = 0;
      this.nodeWorlds = new Float32Array(24 * 4);
      this.nodeWeights = new Float32Array(24);
      this.nodeCount = 24;

      // Persistent smoothed 12-slot attractor pool (zero slot teleportation or sudden jumping)
      this.slots = [
        { nx: 0.56, ny: 0.40, rad: 0.92, weight: 1.0 },
        { nx: -0.60, ny: -0.68, rad: 0.80, weight: 0.92 },
        { nx: -0.58, ny: 0.55, rad: 0.50, weight: 0.0 },
        { nx: 0.65, ny: 0.55, rad: 0.46, weight: 0.0 },
        { nx: 0.55, ny: 0.16, rad: 0.46, weight: 0.0 },
        { nx: -0.55, ny: -0.05, rad: 0.46, weight: 0.0 },
        { nx: 0.68, ny: -0.30, rad: 0.44, weight: 0.0 },
        { nx: -0.25, ny: 0.72, rad: 0.56, weight: 0.0 },
        { nx: -0.25, ny: 0.25, rad: 0.56, weight: 0.0 },
        { nx: -0.25, ny: -0.25, rad: 0.56, weight: 0.0 },
        { nx: -0.25, ny: -0.72, rad: 0.56, weight: 0.0 },
        { nx: 0.0, ny: 0.0, rad: 0.50, weight: 0.0 },
        // 12-17: recital stage marks 01-06 (page-locked, grow as each stage is read)
        { nx: -0.8, ny: 2, rad: 0.4, weight: 0 }, { nx: -0.8, ny: 2, rad: 0.4, weight: 0 },
        { nx: -0.8, ny: 2, rad: 0.4, weight: 0 }, { nx: -0.8, ny: 2, rad: 0.4, weight: 0 },
        { nx: -0.8, ny: 2, rad: 0.4, weight: 0 }, { nx: -0.8, ny: 2, rad: 0.4, weight: 0 },
        // 18-23: paragraph ends of stages 01-06 (reading-path mode)
        { nx: 0, ny: 2, rad: 0.4, weight: 0 }, { nx: 0, ny: 2, rad: 0.4, weight: 0 },
        { nx: 0, ny: 2, rad: 0.4, weight: 0 }, { nx: 0, ny: 2, rad: 0.4, weight: 0 },
        { nx: 0, ny: 2, rad: 0.4, weight: 0 }, { nx: 0, ny: 2, rad: 0.4, weight: 0 }
      ];

      this.linkFade = new Map();
      this.stages = [];
      this.stageRead = [];
      // net=path (default): reading path across the text; net=stage: knots on the left
      // spine (previous B); net=screen: original screen-anchored band
      const nm = (location.search.match(/[?&]net=(\w+)/) || [])[1] || 'path';
      this.netMode = nm === 'screen' || nm === 'stage' ? nm : 'path';
      this.stageMode = this.netMode !== 'screen';
      this.pathMode = this.netMode === 'path';
      this.lastT = null;

      this.initGL();
      this.bindEvents();
      this.resize();
      if (this.reduced) {
        this.renderFrame(performance.now());
      } else {
        this.play();
      }
    }

    initGL() {
      const gl = this.canvas.getContext('webgl2', {
        alpha: true,
        antialias: false,
        premultipliedAlpha: false,
        powerPreference: 'high-performance'
      });
      if (!gl) {
        this.initFallback();
        return;
      }
      // v6 quality: split rendering when float render targets exist (geometry at
      // half resolution, lines at full device resolution); otherwise single pass
      let prog = null;
      this.split = false;
      if (gl.getExtension('EXT_color_buffer_float')) {
        const geo = createProgram(gl, VS, FS.replace('#version 300 es', '#version 300 es\n#define GEO_PASS'));
        const line = geo && createProgram(gl, VS, FS_LINE);
        if (geo && line) {
          prog = geo;
          this.lineProg = line;
          this.lu = {
            g0: gl.getUniformLocation(line, 'uG0'),
            g1: gl.getUniformLocation(line, 'uG1'),
            g2: gl.getUniformLocation(line, 'uG2'),
            geoRes: gl.getUniformLocation(line, 'uGeoRes'),
            fullRes: gl.getUniformLocation(line, 'uFullRes')
          };
          this.fbo = gl.createFramebuffer();
          this.geoTex = [gl.createTexture(), gl.createTexture(), gl.createTexture()];
          this.geoW = 0;
          this.geoH = 0;
          this.split = true;
        }
      }
      if (!prog) prog = createProgram(gl, VS, FS);
      if (!prog) {
        this.initFallback();
        return;
      }

      const vao = gl.createVertexArray();
      gl.bindVertexArray(vao);
      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

      this.gl = gl;
      this.prog = prog;
      this.vao = vao;
      this.u = {
        res: gl.getUniformLocation(prog, 'uRes'),
        time: gl.getUniformLocation(prog, 'uTime'),
        scroll: gl.getUniformLocation(prog, 'uScroll'),
        pointer: gl.getUniformLocation(prog, 'uPointer'),
        pointerActive: gl.getUniformLocation(prog, 'uPointerActive'),
        focus: gl.getUniformLocation(prog, 'uFocus'),
        focusActive: gl.getUniformLocation(prog, 'uFocusActive'),
        camRo: gl.getUniformLocation(prog, 'uCamRo'),
        camTa: gl.getUniformLocation(prog, 'uCamTa'),
        nodeWorld: gl.getUniformLocation(prog, 'uNodeWorld'),
        nodeWeight: gl.getUniformLocation(prog, 'uNodeWeight'),
        nodeCount: gl.getUniformLocation(prog, 'uNodeCount'),
        edgeQuiet: gl.getUniformLocation(prog, 'uEdgeQuiet'),
        pageOff: gl.getUniformLocation(prog, 'uPageOff'),
        spineAmt: gl.getUniformLocation(prog, 'uSpineAmt'),
        spineThin: gl.getUniformLocation(prog, 'uSpineThin'),
        pullMax: gl.getUniformLocation(prog, 'uPullMax')
      };
      this.usingWebGL2 = true;
    }

    initFallback() {
      if (window.RedMeshField) {
        this.fallback = new window.RedMeshField(this.canvas, { palette: 'paper', mode: 'field' });
        return;
      }
      const s = document.createElement('script');
      s.src = 'assets/js/red-mesh.js';
      s.async = true;
      s.onload = () => {
        if (!this.usingWebGL2 && window.RedMeshField && !this.fallback) {
          this.fallback = new window.RedMeshField(this.canvas, { palette: 'paper', mode: 'field' });
        }
      };
      document.head.appendChild(s);
    }

    bindEvents() {
      this._onResize = () => this.resize();
      this._onVisibility = () => {
        if (document.hidden) this.pause();
        else if (!this.reduced) this.play();
      };
      window.addEventListener('resize', this._onResize, { passive: true });
      document.addEventListener('visibilitychange', this._onVisibility);
      // v6: survive GPU resets (driver TDR, backgrounding) instead of staying blank
      this.canvas.addEventListener('webglcontextlost', e => {
        e.preventDefault();
        this.usingWebGL2 = false;
        this.gl = null;
      });
      this.canvas.addEventListener('webglcontextrestored', () => {
        this.initGL();
        this.resize();
      });
      if (this.foreCanvas && this.foreGL) {
        this.foreCanvas.addEventListener('webglcontextlost', e => {
          e.preventDefault();
          this.foreGL = null;
        });
        this.foreCanvas.addEventListener('webglcontextrestored', () => {
          const fgl = new ForeGLRenderer(this.foreCanvas);
          if (fgl.ok) this.foreGL = fgl;
          this.frameDirty = true;
        });
      }
    }

    resize() {
      this.frameDirty = true;
      const cssW = Math.max(1, window.innerWidth);
      const cssH = Math.max(1, window.innerHeight);
      // split mode draws lines at the full device resolution (cap 2x); the expensive
      // geometry runs at half of that and is the part the adaptive scale reduces
      const dpr = Math.min(window.devicePixelRatio || 1, this.split ? 2 : 1.25);
      this.dpr = dpr;
      this.w = cssW;
      this.h = cssH;

      if (this.foreCanvas && this.foreCtx) {
        // (threads use the same device resolution as the net's line pass)
        this.foreCanvas.width = Math.round(cssW * dpr);
        this.foreCanvas.height = Math.round(cssH * dpr);
        this.foreCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
      }

      if (!this.usingWebGL2 || !this.gl) return;
      // adaptive render scale for the GPU net only (threads and text stay sharp)
      const gs = this.split ? dpr : dpr * (this.renderScale || 1);
      const rw = Math.round(cssW * gs);
      const rh = Math.round(cssH * gs);
      if (this.canvas.width !== rw || this.canvas.height !== rh) {
        this.canvas.width = rw;
        this.canvas.height = rh;
      }
      this.gl.viewport(0, 0, rw, rh);
      if (this.split) {
        const gw = Math.max(1, Math.round(rw * 0.5 * (this.renderScale || 1)));
        const gh = Math.max(1, Math.round(rh * 0.5 * (this.renderScale || 1)));
        if (gw !== this.geoW || gh !== this.geoH) {
          const gl = this.gl;
          for (let ti = 0; ti < this.geoTex.length; ti++) {
            const tex = this.geoTex[ti];
            gl.bindTexture(gl.TEXTURE_2D, tex);
            // oG2 only stores scalar tear in [0, 1], so R8 saves 31% MRT bandwidth with identical precision
            if (ti === 2) {
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, gw, gh, 0, gl.RED, gl.UNSIGNED_BYTE, null);
            } else {
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, gw, gh, 0, gl.RGBA, gl.FLOAT, null);
            }
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
          for (let k = 0; k < 3; k++) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + k, gl.TEXTURE_2D, this.geoTex[k], 0);
          gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2]);
          const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          if (!ok) console.warn('[SynomareMeshShader] geometry framebuffer incomplete');
          this.geoW = gw;
          this.geoH = gh;
        }
      }
    }

    setScroll(ratio) {
      this.scrollTarget = Math.max(0, Math.min(1, ratio || 0));
      if (this.fallback) this.fallback.setScroll?.(this.scrollTarget);
    }

    setPointer(nx, ny, active, clientX, clientY) {
      this.pointer.targetX = nx;
      this.pointer.targetY = ny;
      this.pointer.active = active ? 1 : 0;
      if (typeof clientX === 'number') this.pointer.clientX = clientX;
      if (typeof clientY === 'number') this.pointer.clientY = clientY;
      if (this.fallback) this.fallback.setPointer?.(nx, ny, active);
    }

    setCardFocus(nx, ny, active, cardInfo) {
      this.focus.targetX = nx;
      this.focus.targetY = ny;
      this.focus.active = active ? 1 : 0;
      this.focus.card = active ? (cardInfo || null) : null;
      if (this.fallback) this.fallback.setFocus?.(nx, ny, active);
    }

    setFieldAnchors(anchors, spineX) {
      this.frameDirty = true;
      this.fieldAnchors = Array.isArray(anchors) ? anchors : [];
      // remember page position so every frame can re-derive the exact screen position
      const sy = window.scrollY || 0;
      for (const a of this.fieldAnchors) if (a && typeof a.py === 'number') a.pageY = a.py + sy;
      if (typeof spineX === 'number') this.spineX = spineX;
    }

    // v6 stage mode: page positions of the recital stage marks (01-06)
    setStages(list) {
      this.stages = Array.isArray(list) ? list : [];
      while (this.stageRead.length < this.stages.length) this.stageRead.push(0);
    }

    updateStageRead(dt) {
      if (!this.stageMode) return;
      const sy = window.scrollY || 0, vh = Math.max(1, this.h);
      for (let i = 0; i < this.stages.length; i++) {
        const y = this.stages[i].pageY - sy;
        // a stage counts as being read while its number sits in the upper reading band;
        // the amount only ever accumulates (what was read stays netted)
        if (y > vh * 0.08 && y < vh * 0.72) {
          this.stageRead[i] = Math.min(1, (this.stageRead[i] || 0) + dt / 1.8);
        }
      }
    }

    setActiveGlyphs(glyphs, ptrState) {
      this.frameDirty = true;
      this.topologyDirty = true;
      this.activeGlyphs = Array.isArray(glyphs) ? glyphs : [];
      const sy = window.scrollY || 0;
      for (const g of this.activeGlyphs) if (typeof g.pageY !== 'number') g.pageY = g.y + sy;
      if (ptrState && typeof ptrState.x === 'number') {
        this.pointer.clientX = ptrState.x;
        this.pointer.clientY = ptrState.y;
      }
    }

    play() {
      if (this.running) return;
      this.running = true;
      const loop = (now) => {
        if (!this.running) return;
        this.renderFrame(now);
        this.raf = requestAnimationFrame(loop);
      };
      this.raf = requestAnimationFrame(loop);
    }

    pause() {
      this.running = false;
      if (this.raf) cancelAnimationFrame(this.raf);
      this.raf = null;
    }

    buildNodesAndCamera() {
      const s = this.scroll;
      const px = this.pointer.x;
      const py = this.pointer.y;
      // Suppress pointer camera shake while inside .recital so mesh stays rock-steady while zooming letters
      const camPtr = Math.max(0, 1 - s * 1.35);
      const ro = [
        0.22 * (1 - s) + 0.10 * s + px * 0.018 * camPtr,
        -0.06 * (1 - s) - 0.18 * s + py * 0.012 * camPtr,
        3.85
      ];
      const ta = [
        px * 0.012 * camPtr,
        -0.04 * s,
        0.0
      ];
      const ww = norm3([ta[0] - ro[0], ta[1] - ro[1], ta[2] - ro[2]]);
      const uu = norm3(cross3(ww, [0, 1, 0]));
      const vv = cross3(uu, ww);
      const asp = Math.max(0.45, this.w / Math.max(1, this.h));

      const vw = Math.max(1, this.w);
      const spineNx = this.spineX !== null ? (this.spineX / vw) * 2 - 1 : -0.78;

      // Slot 0 & Slot 1: persistent diagonal collage -> left spine backbone
      // Field (top): slot0 sits on the collage, slot1 low-left -> the diagonal band.
      // Recital (stage mode, default): the band no longer hangs from a fixed screen
      // corner. It runs along the spine between the first and last stage (01-06) that
      // has been read, page-locked, and each read stage keeps a knot of net at its
      // number. '?net=screen' restores the previous screen-anchored band.
      const vhPx = Math.max(1, this.h);
      const b = this.stageMode ? Math.min(1, Math.max(0, (s - 0.45) / 0.4)) : 0;
      const bb = b * b * (3 - 2 * b);
      let topNy = 0.58, botNy = -0.68, spineRead = 0;
      if (this.stageMode && this.stages.length) {
        let top = null, bot = null;
        for (let i = 0; i < this.stages.length; i++) {
          const st = this.stages[i];
          if ((this.stageRead[i] || 0) < 0.04) continue;
          const ny = -(((st.pageY - (window.scrollY || 0)) / vhPx) * 2 - 1);
          if (top === null || ny > top) top = ny;
          if (bot === null || ny < bot) bot = ny;
          spineRead = Math.max(spineRead, this.stageRead[i]);
        }
        if (top !== null) {
          topNy = Math.max(-2.2, Math.min(2.2, top + 0.05));
          botNy = Math.max(-2.2, Math.min(2.2, bot - 0.35));   // trail a little below the last read stage
        }
      }
      const s0TargetNx = 0.56 * (1 - s) + (spineNx + 0.16) * s;
      const s0TargetNy = 0.40 * (1 - s) + (0.58 * (1 - bb) + topNy * bb) * s;
      const s1TargetNx = spineNx + 0.18 * (1 - s);
      const s1TargetNy = -0.68 * (1 - bb) + botNy * bb;
      // targets are already continuous (s is smoothed; stage positions are page-exact),
      // so they are applied directly: no catch-up lag while scrolling
      this.slots[0].nx = s0TargetNx;
      this.slots[0].ny = s0TargetNy;
      this.slots[0].rad = 0.92;
      this.slots[0].weight = 1.0 * (1 - bb) + 0.12 * bb;
      this.slots[1].nx = s1TargetNx;
      this.slots[1].ny = s1TargetNy;
      this.slots[1].rad = 0.80;
      this.slots[1].weight = 0.92 * (1 - bb);
      this.spineAmt = this.pathMode ? (1 - bb) : (1 - bb) + bb * Math.min(1, spineRead * 1.1);
      this.spineThin = bb;
      if (this.pathMode) {
        // reading-path mode: the illustration's net does not migrate to the left edge.
        // Its knot (slot0) and the low end of the diagonal band (slot1) keep the exact
        // positions they have at the top of the page and simply scroll away with it.
        const lift = (2 * (window.scrollY || 0)) / vhPx;
        this.slots[0].nx = 0.56;
        this.slots[0].ny = 0.40 + lift;
        this.slots[0].weight = 1.0;
        this.slots[1].nx = spineNx + 0.18;
        this.slots[1].ny = -0.68 + lift;
        this.slots[1].weight = 0.92;
        this.spineAmt = 1;
        this.spineThin = 0;
      }

      // stage knots: exact page position, weight grows with how far that stage was read;
      // later stages (where the self-introduction has worn further) pull wider
      const ease = 1 - Math.exp(-(this.dtS || 0.016) * 2.6);   // ~1 s settle at any fps
      const sy0 = window.scrollY || 0;
      for (let i = 0; i < 6; i++) {
        const slot = this.slots[12 + i];       // start knot (stage number)
        const tail = this.slots[18 + i];       // end knot (last character of the paragraph)
        const st = this.stages[i];
        if (!this.stageMode || !st) {
          slot.weight += (0 - slot.weight) * ease;
          tail.weight += (0 - tail.weight) * ease;
          continue;
        }
        const read = this.stageRead[i] || 0;
        slot.ny = -(((st.pageY - sy0) / vhPx) * 2 - 1);
        if (this.pathMode) {
          // reading path: a small knot where the stage begins, a larger one where it
          // trails off; later stages (more worn) leave bigger knots at their ends
          slot.nx = ((st.pageX / Math.max(1, this.w)) * 2 - 1) + 0.03;
          slot.rad = 0.26;
          slot.weight += (0 - slot.weight) * ease;   // no start knots: they lined up on the left
          const ex = typeof st.endX === 'number' ? st.endX : st.pageX;
          const ey = typeof st.endY === 'number' ? st.endY : st.pageY;
          tail.nx = (ex / Math.max(1, this.w)) * 2 - 1;
          tail.ny = -(((ey - sy0) / vhPx) * 2 - 1);
          tail.rad = 0.26 + 0.07 * i;
          tail.weight += (read * (0.6 + 0.08 * i) * bb - tail.weight) * ease;
        } else {
          slot.nx = ((st.pageX / Math.max(1, this.w)) * 2 - 1) + 0.22;   // reach into the paragraph
          slot.rad = 0.42 + 0.12 * i;                 // 01 small knot ... 06 wide snarl
          slot.weight += (read * (0.7 + 0.08 * i) * bb - slot.weight) * ease;
          tail.weight += (0 - tail.weight) * ease;
        }
      }

      // Slots 2..6: fixed 5 DOM pin attractors (smoothly fading weight -> 0 when off-screen)
      const anchorByName = new Map();
      for (let i = 0; i < this.fieldAnchors.length; i++) {
        const a = this.fieldAnchors[i];
        if (a && a.kind === 'pin' && a.name) anchorByName.set(a.name, a);
      }
      const linksAnchor = anchorByName.get('links');
      for (let k = 0; k < 5; k++) {
        const slot = this.slots[2 + k];
        let a = anchorByName.get(PIN_SLOT_NAMES[k]);
        if (PIN_SLOT_NAMES[k] === 'notes' && linksAnchor && (linksAnchor.active || (a && a.ny > 1.25 && linksAnchor.ny <= 1.25))) {
          a = linksAnchor;
        }
        if (a && Math.abs(a.ny) <= 1.28) {
          const tRad = (a.radius || 0.46) + (a.active ? 0.22 : 0);
          const tWt = (a.weight || 0.72) + (a.active ? 0.42 : 0);
          slot.nx += (a.nx - slot.nx) * 0.08;
          slot.ny += (a.ny - slot.ny) * 0.08;
          slot.rad += (tRad - slot.rad) * 0.06;
          slot.weight += (tWt - slot.weight) * 0.06;
        } else {
          slot.weight += (0 - slot.weight) * 0.06;
        }
      }

      // Slots 7..10: 4 fixed vertical-band glyph cluster attractors ([0.5..1], [0..0.5], [-0.5..0], [-1..-0.5])
      const bandAcc = [
        { sumX: 0, sumY: 0, sumW: 0, count: 0 },
        { sumX: 0, sumY: 0, sumW: 0, count: 0 },
        { sumX: 0, sumY: 0, sumW: 0, count: 0 },
        { sumX: 0, sumY: 0, sumW: 0, count: 0 }
      ];
      for (let i = 0; i < this.activeGlyphs.length; i++) {
        const g = this.activeGlyphs[i];
        // v6: bucket by page position (half-viewport bands of the document), so a glyph
        // keeps the same attractor while scrolling instead of hopping between bands
        const b = typeof g.pageY === 'number'
          ? ((Math.floor(g.pageY / Math.max(1, this.h * 0.5)) % 4) + 4) % 4
          : (g.ny >= 0.5 ? 0 : g.ny >= 0.0 ? 1 : g.ny >= -0.5 ? 2 : 3);
        const w = Math.max(0.05, g.intensity);
        bandAcc[b].sumX += g.nx * w;
        bandAcc[b].sumY += g.ny * w;
        bandAcc[b].sumW += w;
        bandAcc[b].count++;
      }
      for (let b = 0; b < 4; b++) {
        const slot = this.slots[7 + b];
        const acc = bandAcc[b];
        if (acc.count > 0 && acc.sumW > 0.02) {
          const cx = acc.sumX / acc.sumW;
          const cy = acc.sumY / acc.sumW;
          const tRad = Math.min(0.95, 0.52 + 0.06 * acc.count);
          const tWt = Math.min(1.12, 0.54 + 0.16 * acc.count);
          slot.nx += (cx - slot.nx) * 0.045;
          slot.ny += (cy - slot.ny) * 0.045;
          slot.rad += (tRad - slot.rad) * 0.035;
          slot.weight += (tWt - slot.weight) * 0.035;
        } else {
          // Fade out smoothly in place rather than snapping coordinates
          slot.weight += (0 - slot.weight) * 0.04;
        }
      }

      // Slot 11: persistent smoothed pointer attractor (fades in place when pointer leaves)
      const ptrSlot = this.slots[11];
      if (this.pointer.active > 0.05) {
        ptrSlot.nx += (px - ptrSlot.nx) * 0.06;
        ptrSlot.ny += (py - ptrSlot.ny) * 0.06;
        ptrSlot.rad += ((0.48 + s * 0.12) - ptrSlot.rad) * 0.05;
        ptrSlot.weight += (0.58 - ptrSlot.weight) * 0.045;
      } else {
        ptrSlot.weight += (0 - ptrSlot.weight) * 0.045;
      }

      // Pack only the slots that matter into the uniform arrays: 0 and 1 always (the
      // spine segment reads them by index), then any slot with weight that is near the
      // viewport. The shader loops stop at uNodeCount, so idle slots cost nothing.
      // .z carries a flag: 1 = draw a bridge from the spine (glyph bands + pointer).
      let n = 0;
      let pullMax = 0;
      const order = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      for (let k = 0; k < 6; k++) { order.push(12 + k); if (this.pathMode) order.push(18 + k); }
      for (const i of order) {
        const slot = this.slots[i];
        // path knots stay packed a little further off-screen so a strand leaving the
        // viewport still has its far end
        const reach = i >= 12 && this.pathMode ? 4.0 : 2.6;
        if (i >= 2 && (slot.weight <= 0.01 || Math.abs(slot.ny) > reach)) continue;
        const sx = slot.nx * asp;
        const sy = slot.ny;
        const dx = sx * uu[0] + sy * vv[0] + 1.48 * ww[0];
        const dy = sx * uu[1] + sy * vv[1] + 1.48 * ww[1];
        const dz = sx * uu[2] + sy * vv[2] + 1.48 * ww[2];
        const dl = Math.hypot(dx, dy, dz) || 1;
        const rdz = Math.min(-0.35, dz / dl);
        const tHit = (0.25 - ro[2]) / rdz;
        const base = n * 4;
        this.nodeWorlds[base] = ro[0] + (dx / dl) * tHit;
        this.nodeWorlds[base + 1] = ro[1] + (dy / dl) * tHit;
        this.nodeWorlds[base + 2] = (i >= 7 && i <= 11) ? (this.pathMode ? 0 : 1) : (i >= 12 ? (this.pathMode ? 3 : 2) : 0);
        this.nodeWorlds[base + 3] = slot.rad;
        this.nodeWeights[n] = slot.weight;
        if (this.nodeWorlds[base + 2] < 1.5 && slot.weight > 0.01) pullMax += slot.weight * 0.52;
        n++;
      }
      this.pullMax = pullMax;

      this.nodeCount = n;
      // world units per CSS px on the sheet plane (centre ray), for uPageOff
      const proj = ny => {
        const dx = ny * vv[0] + 1.48 * ww[0], dy = ny * vv[1] + 1.48 * ww[1], dz = ny * vv[2] + 1.48 * ww[2];
        const dl = Math.hypot(dx, dy, dz) || 1;
        const tH = (0.25 - ro[2]) / Math.min(-0.35, dz / dl);
        return ro[1] + (dy / dl) * tH;
      };
      this.worldPerPx = ((proj(0.1) - proj(-0.1)) / 0.2) * (2 / Math.max(1, this.h));
      return { ro, ta };
    }

    renderForeground(t) {
      const fgl = this.foreGL;
      const ctx = this.foreCtx;
      if (!fgl && !ctx) return;

      if (fgl) {
        fgl.begin(this.w, this.h, this.dpr);
      } else {
        ctx.clearRect(0, 0, this.w, this.h);
        ctx.save();
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }

      const spineX = this.spineX !== null ? this.spineX : this.w * 0.08;
      const glyphs = this.activeGlyphs;

      // 1. Sinuous organic branching filaments in .field linking card pins -> collage core
      const target = this.fieldAnchors[0] || { px: this.w * 0.62, py: this.h * 0.28 };
      for (let i = 0; i < this.fieldAnchors.length; i++) {
        const a = this.fieldAnchors[i];
        if (a.kind !== 'pin') continue;
        if (a.py < -40 || a.py > this.h + 40) continue;

        if (a.active || i < 3) {
          const alpha = a.active ? 0.84 : 0.32;
          const loops = a.active ? 3 : 1;
          for (let k = 0; k < loops; k++) {
            const dx = target.px - a.px;
            const dy = target.py - a.py;
            const dist = Math.hypot(dx, dy) || 1;
            const nx = -dy / dist;
            const ny = dx / dist;
            const sway = (k - 1) * (a.active ? 28 : 14) + Math.sin(t * 0.65 + i * 1.7 + k) * 6;
            const pts = [
              [a.px, a.py],
              [a.px + dx * 0.32 + nx * sway, a.py + dy * 0.32 + ny * sway - Math.abs(sway) * 0.35],
              [a.px + dx * 0.68 - nx * sway * 0.55, a.py + dy * 0.68 - ny * sway * 0.55 + Math.abs(sway) * 0.2],
              [target.px + Math.sin(i + k) * 14, target.py + Math.cos(i + k) * 14]
            ];
            if (fgl) {
              const rgb = _PALETTES_RGB[1];
              fgl.pushRibbon(pts, 0, 1, 1.0, a.active ? 1.1 : 0.72, a.active ? 0.85 : 0.55, 0.24, 0.18, rgb[0], rgb[1], rgb[2], alpha, 18);
            } else {
              drawTaperedOrganicSpline(ctx, pts, 1.0, a.active ? 1.1 : 0.72, a.active ? 0.85 : 0.55, 0.24, '196, 31, 31', alpha);
            }
          }

          if (a.active) {
            if (fgl) {
              const rgb = _PALETTES_RGB[1];
              fgl.pushCircle(a.px, a.py, 2.3, rgb[0], rgb[1], rgb[2], 0.92);
            } else {
              ctx.fillStyle = 'rgba(196, 31, 31, 0.92)';
              ctx.beginPath();
              ctx.arc(a.px, a.py, 2.3, 0, Math.PI * 2);
              ctx.fill();
            }
          }
        }
      }

      // 2. v6 glyph entanglement. Threads no longer scribble across the enlarged letter:
      //    roots come from the left spine to the edge of a glyph's wrap ellipse, each
      //    glyph is lassoed by one loop (plus a crossing half-loop once it is fully
      //    grown), and neighbours are tied by a two-ply twist whose crossings
      //    alternate over / under. Keys stay on stable glyph ids, so nothing pops.
      const wrapR = g => [g.w * 0.5 + 3, Math.max(6, g.h * 0.30)];
      const dtF = this.dtS || 0.016;
      const kFadeIn = 1 - Math.exp(-dtF * 4.0);
      const kFadeOut = 1 - Math.exp(-dtF * 4.7);

      if (this.topologyDirty || !this.desiredKeys) {
        const desiredKeys = new Set();
        if (glyphs.length > 0) {
          let leftmost = glyphs[0];
          for (let i = 1; i < glyphs.length; i++) if (glyphs[i].x < leftmost.x) leftmost = glyphs[i];

          for (let i = 0; i < glyphs.length; i++) {
            const g = glyphs[i];
            if (g === leftmost || g.id % 5 === 0) {
              const rKey = `r-${g.id}`;
              desiredKeys.add(rKey);
              let entry = this.linkFade.get(rKey);
              if (!entry) { entry = { kind: 'root', fade: 0 }; this.linkFade.set(rKey, entry); }
              entry.g = g;
            }
          }

          // two nearest neighbours per glyph using squared distances (cached until activeGlyphs changes)
          const MAX_D2 = 340 * 340;
          const MIN_D2 = 10 * 10;
          const SEC_D2 = 170 * 170;
          for (let i = 0; i < glyphs.length; i++) {
            const g1 = glyphs[i];
            let n1 = null, d1 = MAX_D2, n2 = null, d2 = MAX_D2;
            const g1x = g1.x, g1y = g1.y;
            for (let j = 0; j < glyphs.length; j++) {
              if (i === j) continue;
              const g2 = glyphs[j];
              const ddx = g2.x - g1x;
              if (ddx > 340 || ddx < -340) continue;
              const ddy = g2.y - g1y;
              if (ddy > 340 || ddy < -340) continue;
              const dist2 = ddx * ddx + ddy * ddy;
              if (dist2 < MIN_D2 || dist2 > MAX_D2) continue;
              if (dist2 < d1) { n2 = n1; d2 = d1; n1 = g2; d1 = dist2; }
              else if (dist2 < d2) { n2 = g2; d2 = dist2; }
            }
            const pickCount = n2 && d2 < SEC_D2 ? 2 : (n1 ? 1 : 0);
            for (let p = 0; p < pickCount; p++) {
              const g2 = p === 0 ? n1 : n2;
              const a = g1.id < g2.id ? g1 : g2;
              const b = g1.id < g2.id ? g2 : g1;
              const bKey = `b-${a.id}-${b.id}`;
              if (desiredKeys.has(bKey)) continue;
              desiredKeys.add(bKey);
              let entry = this.linkFade.get(bKey);
              if (!entry) { entry = { kind: 'bridge', fade: 0 }; this.linkFade.set(bKey, entry); }
              entry.a = a;
              entry.b = b;
            }
          }
        }
        this.desiredKeys = desiredKeys;
        this.topologyDirty = false;
      }

      const desiredKeys = this.desiredKeys;
      const vhMargin = this.h + 80;
      const crossings = [];
      if (!fgl && !this._buckets) this._buckets = createBucketPool();
      const buckets = this._buckets;

      // roots and bridges first, so the glyph lassos can pass over them
      for (const [key, entry] of this.linkFade.entries()) {
        if (desiredKeys.has(key)) {
          if (entry.fade < 1) {
            entry.fade += (1 - entry.fade) * kFadeIn;
            if (1 - entry.fade < 0.004) entry.fade = 1;
          }
        } else {
          entry.fade += (0 - entry.fade) * kFadeOut;
          if (entry.fade < 0.01) { this.linkFade.delete(key); continue; }
        }

        if (entry.kind === 'root' && entry.g) {
          const g = entry.g;
          if (g.y + g.h < -80 || g.y - g.h > vhMargin) continue;
          const [rx, ry] = wrapR(g);
          const offsetIdx = (g.id % 3) - 1;
          const rootY = Math.max(48, Math.min(this.h - 48, g.y + offsetIdx * 34));
          const end = edgeToward(g, spineX, rootY + (g.y - rootY) * 0.3, rx, ry);
          const wave = Math.sin(t * 0.35 + g.id) * 6;
          const pts = [
            [spineX, rootY],
            [spineX + (end[0] - spineX) * 0.24, rootY + wave * 0.5],
            [spineX + (end[0] - spineX) * 0.58, (rootY + end[1]) * 0.5 - wave],
            [end[0] - rx * 0.35, end[1] + ry * 0.12],
            end
          ];
          const prog = Math.min(1, g.intensity * entry.fade);
          const alpha = (0.34 + 0.42 * g.intensity) * entry.fade;
          if (fgl) {
            const rgb = _PALETTES_RGB[0];
            fgl.pushRibbon(pts, 0, prog, prog, 0.9, 0.75, 0.32, 0.18, rgb[0], rgb[1], rgb[2], alpha, 16);
          } else {
            pushBucket(buckets, 0, alpha, pts, 0, prog, prog, 0.9, 0.75, 0.32);
          }
        } else if (entry.kind === 'bridge' && entry.a && entry.b) {
          const g1 = entry.a, g2 = entry.b;
          if ((g1.y + g1.h < -80 && g2.y + g2.h < -80) || (g1.y - g1.h > vhMargin && g2.y - g2.h > vhMargin)) continue;
          const [r1x, r1y] = wrapR(g1), [r2x, r2y] = wrapR(g2);
          const p1 = edgeToward(g1, g2.x, g2.y, r1x, r1y);
          const p2 = edgeToward(g2, g1.x, g1.y, r2x, r2y);
          const dx = p2[0] - p1[0], dy = p2[1] - p1[1];
          const dist = Math.hypot(dx, dy);
          if (dist < 6) continue;
          const nx = -dy / dist, ny = dx / dist;
          const half = Math.max(2, Math.round(dist / 46));          // half-twists along the span
          const amp = Math.min(6.5, 2.2 + dist * 0.022);
          const bow = Math.min(24, dist * 0.13) * ((g1.id + g2.id) % 2 ? 1 : -1) + Math.sin(t * 0.35 + g1.id + g2.id) * 3;
          const M = Math.max(10, half * 4);
          const ply1 = new Array(M + 1), ply2 = new Array(M + 1);
          const invM = 1 / M;
          for (let j = 0; j <= M; j++) {
            const u = j * invM;
            const sinPiU = Math.sin(Math.PI * u);
            const env = Math.sqrt(sinPiU);
            const bx = p1[0] + dx * u + nx * bow * sinPiU;
            const by = p1[1] + dy * u + ny * bow * sinPiU;
            const off = amp * Math.sin(Math.PI * half * u) * env;
            ply1[j] = [bx + nx * off, by + ny * off];
            ply2[j] = [bx - nx * off, by - ny * off];
          }
          const prog = Math.min(1, Math.min(g1.intensity, g2.intensity) * entry.fade);
          const alpha = Math.min(0.8, (0.24 + 0.52 * Math.min(g1.intensity, g2.intensity)) * entry.fade);
          if (fgl) {
            const c1 = _PALETTES_RGB[1], c2 = _PALETTES_RGB[2];
            fgl.pushRibbon(ply1, 0, prog, prog, 0.5, 0.95, 0.5, 0.18, c1[0], c1[1], c1[2], alpha, 16);
            fgl.pushRibbon(ply2, 0, prog, prog, 0.4, 0.8, 0.4, 0.18, c2[0], c2[1], c2[2], alpha * 0.9, 16);
          } else {
            pushBucket(buckets, 1, alpha, ply1, 0, prog, prog, 0.5, 0.95, 0.5);
            pushBucket(buckets, 2, alpha * 0.9, ply2, 0, prog, prog, 0.4, 0.8, 0.4);
          }
          // collect crossings to batch all destination-out halos into a single GPU pass
          if (prog >= 0.02 && alpha >= 0.01) {
            const padU = (0.7 * invM) * 2;
            for (let c = 1; c < half; c++) {
              const u = c / half;
              if (u > prog) break;
              const from = Math.max(0, u - padU);
              const to = Math.min(prog, u + padU);
              if (to - from < 0.004) continue;
              const odd = (c & 1) === 1;
              crossings.push({
                pts: odd ? ply1 : ply2,
                p: prog,
                from,
                to,
                colorIdx: odd ? 1 : 2,
                alpha: odd ? alpha : alpha * 0.9
              });
            }
          }
        }
      }

      // Pass 1: flush all field filaments, roots & bridge strands
      if (fgl) fgl.flush(false);
      else flushBuckets(ctx, buckets, 16);

      // Pass 2: bridge crossing halos (1 destination-out draw) + over-crossings (1 draw)
      if (crossings.length > 0) {
        if (fgl) {
          for (let i = 0; i < crossings.length; i++) {
            const c = crossings[i];
            fgl.pushRibbon(c.pts, Math.max(0, c.from + 0.01), Math.min(c.to, c.p) - 0.01, c.p, 0.5, 0.95, 0.5, 1.3, 0, 0, 0, 0.92, 6);
          }
          fgl.flush(true);
          for (let i = 0; i < crossings.length; i++) {
            const c = crossings[i];
            const rgb = _PALETTES_RGB[c.colorIdx];
            fgl.pushRibbon(c.pts, c.from, c.to, c.p, 0.5, 0.95, 0.5, 0.18, rgb[0], rgb[1], rgb[2], c.alpha, 6);
          }
          fgl.flush(false);
        } else {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = 'rgba(0,0,0,0.92)';
          ctx.beginPath();
          for (let i = 0; i < crossings.length; i++) {
            const c = crossings[i];
            appendRibbonPath(ctx, c.pts, Math.max(0, c.from + 0.01), Math.min(c.to, c.p) - 0.01, c.p, 0.5, 0.95, 0.5, 1.3, 6);
          }
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          for (let i = 0; i < crossings.length; i++) {
            const c = crossings[i];
            pushBucket(buckets, c.colorIdx, c.alpha, c.pts, c.from, c.to, c.p, 0.5, 0.95, 0.5);
          }
          flushBuckets(ctx, buckets, 6);
        }
      }

      // binding bands: each enlarged glyph is wrapped once around its waist (twice
      // when fully grown). Batched into 3 passes (all backs -> 1 destination-out halo
      // pass -> all fronts).
      const frontBands = [];
      const buildBand = (g, cy, rx, ry, tilt, p, alpha, colorIdx, wFront, withTails) => {
        const cosT = Math.cos(tilt), sinT = Math.sin(tilt);
        const pt = th => {
          const ex = Math.cos(th) * rx, ey = Math.sin(th) * ry;
          return [g.x + ex * cosT - ey * sinT, cy + ex * sinT + ey * cosT];
        };
        const back = [], front = [];
        if (withTails) {
          const L0 = pt(Math.PI);
          back.push([L0[0] - rx * 0.32, L0[1] + ry * 1.6]);
        }
        for (let k = 0; k <= 8; k++) back.push(pt(Math.PI + Math.PI * (k / 8)));
        for (let k = 0; k <= 8; k++) front.push(pt(Math.PI * (k / 8)));
        if (withTails) {
          const L = pt(Math.PI);
          front.push([L[0] - rx * 0.30, L[1] - ry * 1.1]);
          front.push([L[0] - rx * 0.55, L[1] - ry * 0.2 + 4]);
        }
        const pb = Math.min(1, p * 2), pf = Math.max(0, Math.min(1, p * 2 - 1));
        if (fgl) {
          const rgb = _PALETTES_RGB[colorIdx];
          fgl.pushRibbon(back, 0, pb, pb, 0.2, wFront * 0.45, 0.2, 0.18, rgb[0], rgb[1], rgb[2], alpha * 0.34, 12);
        } else {
          pushBucket(buckets, colorIdx, alpha * 0.34, back, 0, pb, pb, 0.2, wFront * 0.45, 0.2);
        }
        if (pf >= 0.02 && alpha >= 0.01) {
          frontBands.push({ pts: front, p: pf, wStart: wFront * 0.6, wMid: wFront, wEnd: 0.24, colorIdx, alpha });
        }
      };

      for (let i = 0; i < glyphs.length; i++) {
        const g = glyphs[i];
        if (g.y + g.h < -80 || g.y - g.h > vhMargin) continue;
        const sx = g.seedX || 0, sy = g.seedY || 0;
        const rx = g.w * 0.5 + 3;
        const ry = Math.max(3, g.h * 0.085 + 2);
        const tilt = sx * 0.32;
        const alpha = Math.min(0.88, 0.3 + 0.58 * g.intensity);
        const p = Math.min(1, g.intensity);
        buildBand(g, g.y + g.h * (0.10 + sy * 0.06), rx, ry, tilt, p, alpha, 3, 1.2, true);
        if (g.intensity > 0.6) {
          const p2 = (g.intensity - 0.6) / 0.4;
          buildBand(g, g.y - g.h * (0.16 - sx * 0.05), rx * 0.92, ry * 0.9, -tilt * 0.7 - 0.12, p2, alpha * 0.85, 2, 0.9, false);
        }
      }

      // Pass 3: all band backs
      if (fgl) fgl.flush(false);
      else flushBuckets(ctx, buckets, 12);

      // Pass 4: all band front halos (1 destination-out draw) + all band fronts (1 draw)
      if (frontBands.length > 0) {
        if (fgl) {
          for (let i = 0; i < frontBands.length; i++) {
            const b = frontBands[i];
            fgl.pushRibbon(b.pts, 0.01, b.p - 0.01, b.p, b.wStart, b.wMid, b.wEnd, 1.2, 0, 0, 0, 0.92, 12);
          }
          fgl.flush(true);
          for (let i = 0; i < frontBands.length; i++) {
            const b = frontBands[i];
            const rgb = _PALETTES_RGB[b.colorIdx];
            fgl.pushRibbon(b.pts, 0, b.p, b.p, b.wStart, b.wMid, b.wEnd, 0.18, rgb[0], rgb[1], rgb[2], b.alpha, 12);
          }
          fgl.flush(false);
        } else {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = 'rgba(0,0,0,0.92)';
          ctx.beginPath();
          for (let i = 0; i < frontBands.length; i++) {
            const b = frontBands[i];
            appendRibbonPath(ctx, b.pts, 0.01, b.p - 0.01, b.p, b.wStart, b.wMid, b.wEnd, 1.2, 12);
          }
          ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
          for (let i = 0; i < frontBands.length; i++) {
            const b = frontBands[i];
            pushBucket(buckets, b.colorIdx, b.alpha, b.pts, 0, b.p, b.p, b.wStart, b.wMid, b.wEnd);
          }
          flushBuckets(ctx, buckets, 12);
        }
      }

      if (fgl) fgl.commit();
      else ctx.restore();
    }

    // v6: everything that belongs to the page (pins, collage anchor, enlarged glyphs,
    // threads still fading out) is re-placed from its page position at the scroll
    // value of *this* frame, so threads never trail behind text while scrolling.
    rebaseToScroll(sy) {
      const vh = Math.max(1, this.h);
      const fix = o => {
        if (!o || typeof o.pageY !== 'number') return;
        o.y = o.pageY - sy;
        o.ny = -((o.y / vh) * 2 - 1);
      };
      for (const g of this.activeGlyphs) fix(g);
      for (const e of this.linkFade.values()) { fix(e.g); fix(e.a); fix(e.b); }
      for (const a of this.fieldAnchors) {
        if (!a || typeof a.pageY !== 'number') continue;
        a.py = a.pageY - sy;
        a.ny = -((a.py / vh) * 2 - 1);
      }
    }

    // zero-allocation numeric fingerprint of everything (besides the slow clock) that
    // feeds a frame; rounded so that converged easing stops registering as change
    stateSignature() {
      let h = 2166136261 | 0;
      const mix = v => { h = Math.imul(h ^ (Math.round(v * 2000) | 0), 16777619); };
      mix(this.scroll);
      mix(this.pointer.x);
      mix(this.pointer.y);
      h = Math.imul(h ^ this.pointer.active, 16777619);
      mix(this.focus.x);
      mix(this.focus.y);
      h = Math.imul(h ^ this.focus.active, 16777619);
      mix(this.renderScale || 1);
      for (let i = 0; i < this.slots.length; i++) {
        const sl = this.slots[i];
        mix(sl.nx); mix(sl.ny); mix(sl.rad); mix(sl.weight);
      }
      for (const e of this.linkFade.values()) mix(e.fade);
      for (let i = 0; i < this.fieldAnchors.length; i++) {
        h = Math.imul(h ^ (this.fieldAnchors[i].active ? 1 : 0), 16777619);
      }
      return h >>> 0;
    }

    renderFrame(now) {
      const t = (now - this.start) * 0.001;
      const sy = window.scrollY || 0;
      if (this.lastScrollY === undefined) this.lastScrollY = sy;
      const dyPx = sy - this.lastScrollY;
      this.lastScrollY = sy;
      this.rebaseToScroll(sy);
      const dtS = this.lastT === null ? 0.016 : Math.min(0.1, Math.max(0, t - this.lastT));
      this.lastT = t;
      this.dtS = dtS;
      // v6: dynamic resolution. Average frame time over ~1 s; below ~40 fps step the
      // net's internal resolution down (min 0.55x), above ~55 fps step back up.
      if (this.usingWebGL2) {
        this.dtAvg = this.dtAvg === undefined ? dtS : this.dtAvg * 0.95 + dtS * 0.05;
        this.scaleClock = (this.scaleClock || 0) + dtS;
        if (this.scaleClock > 1.0) {
          this.scaleClock = 0;
          const cur = this.renderScale || 1;
          let next = cur;
          if (this.dtAvg > 0.025) next = Math.max(0.55, cur - 0.15);
          else if (this.dtAvg < 0.018) next = Math.min(1, cur + 0.1);
          if (Math.abs(next - cur) > 0.01) { this.renderScale = next; this.resize(); }
        }
      }
      this.updateStageRead(dtS);
      if (dyPx !== 0) {
        // page-anchored attractors (pins 2-6, glyph bands 7-10) move by the exact
        // scroll delta; their smoothing now only handles real changes, not scrolling
        const dny = (2 * dyPx) / Math.max(1, this.h);
        for (let k = 2; k <= 10; k++) this.slots[k].ny += dny;
      }
      // Frame-rate independent easing (matches 60fps constants 0.12 / 0.08 across 60Hz-144Hz)
      const kScroll = 1 - Math.exp(-dtS * 7.67);
      const kInput = 1 - Math.exp(-dtS * 5.00);
      this.scroll += (this.scrollTarget - this.scroll) * kScroll;
      if (Math.abs(this.scrollTarget - this.scroll) < 0.0002) this.scroll = this.scrollTarget;
      this.pointer.x += (this.pointer.targetX - this.pointer.x) * kInput;
      if (Math.abs(this.pointer.targetX - this.pointer.x) < 0.0002) this.pointer.x = this.pointer.targetX;
      this.pointer.y += (this.pointer.targetY - this.pointer.y) * kInput;
      if (Math.abs(this.pointer.targetY - this.pointer.y) < 0.0002) this.pointer.y = this.pointer.targetY;
      this.focus.x += (this.focus.targetX - this.focus.x) * kInput;
      if (Math.abs(this.focus.targetX - this.focus.x) < 0.0002) this.focus.x = this.focus.targetX;
      this.focus.y += (this.focus.targetY - this.focus.y) * kInput;
      if (Math.abs(this.focus.targetY - this.focus.y) < 0.0002) this.focus.y = this.focus.targetY;

      const cam = this.buildNodesAndCamera();

      // v6 perf: when nothing input-driven is changing, the only motion left is the
      // slow drift of the relief (~1 px/s) and the threads' sway (~2 px/s). Those are
      // redrawn at ~20 fps instead of every frame; anything that moves faster (scroll,
      // pointer, hover, glyph springs, fades, easing knots) marks the frame dirty and
      // is drawn immediately. A canvas that is not redrawn keeps its last image.
      const sig = this.stateSignature();
      const dirty = this.forceRender || this.frameDirty || dyPx !== 0 || sig !== this.lastSig;
      this.lastSig = sig;
      this.frameDirty = false;
      if (!dirty && this.lastFullDraw !== undefined && now - this.lastFullDraw < 48) return;
      this.lastFullDraw = now;

      if (this.usingWebGL2 && this.gl) {
        const gl = this.gl;
        if (this.split) {
          // pass 1: geometry into the half-resolution float targets
          gl.bindFramebuffer(gl.FRAMEBUFFER, this.fbo);
          gl.viewport(0, 0, this.geoW, this.geoH);
          gl.disable(gl.BLEND);
        }
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.useProgram(this.prog);
        gl.bindVertexArray(this.vao);

        gl.uniform2f(this.u.res, this.split ? this.geoW : this.canvas.width, this.split ? this.geoH : this.canvas.height);
        gl.uniform1f(this.u.time, t);
        gl.uniform1f(this.u.scroll, this.scroll);
        gl.uniform2f(this.u.pointer, this.pointer.x, this.pointer.y);
        gl.uniform1f(this.u.pointerActive, this.pointer.active);
        gl.uniform2f(this.u.focus, this.focus.x, this.focus.y);
        gl.uniform1f(this.u.focusActive, this.focus.active);
        gl.uniform3f(this.u.camRo, cam.ro[0], cam.ro[1], cam.ro[2]);
        gl.uniform3f(this.u.camTa, cam.ta[0], cam.ta[1], cam.ta[2]);
        gl.uniform4fv(this.u.nodeWorld, this.nodeWorlds);
        gl.uniform1fv(this.u.nodeWeight, this.nodeWeights);
        gl.uniform1i(this.u.nodeCount, this.nodeCount);
        gl.uniform1f(this.u.edgeQuiet, 1.0);
        gl.uniform1f(this.u.pageOff, sy * (this.worldPerPx || 0));
        gl.uniform1f(this.u.spineAmt, this.spineAmt === undefined ? 1 : this.spineAmt);
        gl.uniform1f(this.u.spineThin, this.spineThin || 0);
        gl.uniform1f(this.u.pullMax, this.pullMax || 0);
        gl.drawArrays(gl.TRIANGLES, 0, 3);

        if (this.split) {
          // pass 2: crisp lines at full resolution onto the visible canvas
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          gl.viewport(0, 0, this.canvas.width, this.canvas.height);
          gl.enable(gl.BLEND);
          gl.clear(gl.COLOR_BUFFER_BIT);
          gl.useProgram(this.lineProg);
          for (let k = 0; k < 3; k++) {
            gl.activeTexture(gl.TEXTURE0 + k);
            gl.bindTexture(gl.TEXTURE_2D, this.geoTex[k]);
          }
          gl.uniform1i(this.lu.g0, 0);
          gl.uniform1i(this.lu.g1, 1);
          gl.uniform1i(this.lu.g2, 2);
          gl.uniform2f(this.lu.geoRes, this.geoW, this.geoH);
          gl.uniform2f(this.lu.fullRes, this.canvas.width, this.canvas.height);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        }
      }

      this.renderForeground(t);
    }
  }

  window.SynomareMeshShader = SynomareMeshShader;
})();

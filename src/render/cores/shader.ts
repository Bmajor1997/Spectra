/**
 * One flat square per core, always facing the viewer; everything on it is computed in the fragment shader, so a
 * core is two triangles whatever it shows, and stays sharp at every size. Lengths are in core radii.
 */
export const REACH = 2.5;

export const coreVertex = /* glsl */ `
  attribute vec3 aDeep;
  attribute vec3 aBody;
  attribute vec3 aEdge;
  attribute vec3 aOther;
  attribute vec3 aTone;
  attribute vec4 aLook; // energy, colour, ring opacity, whether several share it
  attribute vec4 aMark; // light, badge, ring, detail
  attribute vec4 aFx;   // ripple, pulse, seed, focus
  varying vec2 vP;
  varying vec3 vDeep; varying vec3 vBody; varying vec3 vEdge; varying vec3 vOther; varying vec3 vTone;
  varying vec4 vLook; varying vec4 vMark; varying vec4 vFx;
  void main() {
    vP = position.xy * ${REACH.toFixed(2)};
    vDeep = aDeep; vBody = aBody; vEdge = aEdge; vOther = aOther; vTone = aTone;
    vLook = aLook; vMark = aMark; vFx = aFx;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

export const coreFragment = /* glsl */ `
  uniform float uTime;
  uniform float uGlow;
  uniform float uRays;
  uniform float uContrast;
  uniform vec4 uRing; // radius, thickness, opacity, -
  uniform vec3 uGuard;
  uniform vec3 uDark;
  varying vec2 vP;
  varying vec3 vDeep; varying vec3 vBody; varying vec3 vEdge; varying vec3 vOther; varying vec3 vTone;
  varying vec4 vLook; varying vec4 vMark; varying vec4 vFx;

  const float TAU = 6.2831853;

  // Covered (1) or not (0), one pixel soft whatever the size.
  float ink(float d) { float w = max(fwidth(d), 1e-4); return 1.0 - smoothstep(-0.7 * w, 0.7 * w, d); }
  // A line of this half width, never thinner than a pixel can show.
  float line(float d, float half_) { float w = max(fwidth(d), 1e-4); return 1.0 - smoothstep(half_, half_ + 1.2 * w, abs(d)); }
  void over(inout vec4 o, vec3 c, float a) { o.rgb = c * a + o.rgb * (1.0 - a); o.a = a + o.a * (1.0 - a); }
  // Light: it adds, and covers nothing behind it.
  void add(inout vec4 o, vec3 c, float a) { o.rgb += c * a; }
  float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0.0, 1.0)); }
  float box(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }

  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  // Thin bright crests: how energy tears and joins.
  float crest(vec3 p) { return 1.0 - abs(2.0 * noise(p) - 1.0); }

  // Distance to the nearest edge of a honeycomb, and which cell.
  vec3 comb(vec2 p) {
    const vec2 s = vec2(1.0, 1.7320508);
    vec4 c = floor(vec4(p, p - vec2(0.5, 1.0)) / s.xyxy) + 0.5;
    vec4 h = vec4(p - c.xy * s, p - (c.zw + 0.5) * s);
    vec4 n = dot(h.xy, h.xy) < dot(h.zw, h.zw) ? vec4(h.xy, c.xy) : vec4(h.zw, c.zw + 0.5);
    vec2 a = abs(n.xy);
    return vec3(0.5 - max(dot(a, s * 0.5), a.x), n.zw);
  }

  // ---- State signs, in a disc of radius 1. ----
  float badge(vec2 p, float k) {
    if (k < 1.5) return min(length(p), min(length(p - vec2(0.42, 0.0)), length(p + vec2(0.42, 0.0)))) - 0.15;
    if (k < 2.5) return min(seg(p, vec2(-0.4, 0.18), vec2(0.4, 0.18)), seg(p, vec2(-0.4, -0.18), vec2(0.15, -0.18))) - 0.11;
    if (k < 3.5) return min(seg(p, vec2(0.0, 0.5), vec2(0.0, -0.08)) - 0.12, length(p + vec2(0.0, 0.45)) - 0.14);
    if (k < 4.5) return box(vec2(abs(p.x) - 0.25, p.y), vec2(0.11, 0.42));
    if (k < 5.5) return min(seg(p, vec2(-0.42, 0.0), vec2(-0.12, -0.32)), seg(p, vec2(-0.12, -0.32), vec2(0.42, 0.34))) - 0.11;
    if (k < 6.5) return min(seg(p, vec2(-0.34), vec2(0.34)), seg(p, vec2(-0.34, 0.34), vec2(0.34, -0.34))) - 0.12;
    if (k < 7.5) return box(p, vec2(0.36));
    if (k < 8.5) return min(box(p + vec2(0.0, 0.18), vec2(0.4, 0.3)), max(abs(length(p - vec2(0.0, 0.16)) - 0.26) - 0.08, -p.y));
    if (k > 9.5) {
      // Coming back: most of a circle, and the head of an arrow.
      float ring = max(abs(length(p) - 0.4) - 0.1, -max(-p.x, -p.y));
      return min(ring, max(abs(p.x - 0.4) * 0.9 + p.y - 0.22, -p.y - 0.12));
    }
    float hook = max(abs(length(p - vec2(0.0, 0.2)) - 0.26) - 0.1, -max(p.x, p.y - 0.2));
    return min(min(hook, seg(p, vec2(0.0, -0.06), vec2(0.0, -0.16)) - 0.1), length(p + vec2(0.0, 0.5)) - 0.13);
  }

  void main() {
    vec2 p = vP;
    float d = length(p);
    // The corners of the square show nothing.
    if (d > ${(REACH * 0.97).toFixed(2)}) discard;
    float turn = atan(p.y, p.x) / TAU;
    float energy = clamp(vLook.x + 0.18 * vFx.y, 0.0, 1.2);
    float keep = vLook.y;
    float fine = vMark.w;
    float wisps = step(0.5, vMark.x) * (1.0 - step(1.5, vMark.x));
    float beacon = step(1.5, vMark.x);
    vec3 body = mix(vec3(dot(vBody, vec3(0.3, 0.55, 0.15))), vBody, keep);
    vec3 deep = mix(vec3(dot(vDeep, vec3(0.3, 0.55, 0.15))), vDeep, keep);
    vec3 edge = mix(vec3(dot(vEdge, vec3(0.333))) * 0.7, vEdge, keep);
    float seed = vFx.z * 31.0;
    float ringK = vMark.z;
    vec4 o = vec4(0.0);
    // Everything is gone before the edge of the square.
    float fade = 1.0 - smoothstep(1.1, ${REACH.toFixed(2)} * 0.97, d);
    float inner = step(1.5, ringK) * (1.0 - step(2.5, ringK));
    // Held: its light stays inside.
    fade *= 1.0 - inner * smoothstep(0.9, 1.3, d);

    // Without light it is still there: a dark disc with an edge.
    float out_ = 1.0 - smoothstep(0.0, 0.35, energy);
    over(o, mix(deep, body, 0.4), out_ * ink(d - 0.72) * 0.9);
    over(o, mix(body, edge, 0.35), out_ * line(d - 0.72, 0.06));

    if (energy > 0.01) {
      vec2 dir = p / max(d, 1e-3);
      float t = uTime;
      // Rays: many thin ones of unequal length that slowly come and go. A wisp also bends on its way out.
      vec2 way = p + 1e-4;
      if (wisps > 0.5) way += (vec2(noise(vec3(p * 1.5, t * 0.22 + seed)), noise(vec3(p * 1.5, t * 0.22 + seed + 9.0))) - 0.5) * 0.7 * d;
      way = normalize(way);
      float long_ = noise(vec3(way * 2.4, t * 0.18 + seed));
      float needle = noise(vec3(way * 11.0, t * 0.3 + seed + 4.0));
      float ray = pow(needle, 3.0) * 1.5;
      if (fine > 0.0) ray += fine * pow(noise(vec3(way * 26.0, seed + 2.0)), 3.0) * 0.9;
      if (wisps > 0.5) ray = ray * 0.6 + pow(crest(vec3(way * 4.2, d * 0.4 - t * 0.2 + seed)), 9.0) * 1.5;
      float reach = uRays * (0.32 + 0.38 * energy) * (0.55 + 0.9 * long_);
      ray *= exp(-d / reach) * 1.9;
      // The cross of light every bright point has, longest upwards and down.
      ray += (exp(-abs(p.x) * 15.0 - abs(p.y) * 1.7) + 0.5 * exp(-abs(p.y) * 17.0 - abs(p.x) * 2.3)) * mix(0.55, 0.85, beacon);
      float glow = uGlow * exp(-d * 2.3) * 0.75;
      // Mixed as the eye sees it, and only then turned into light: this keeps the colour in the faint parts.
      vec3 seen = vec3(0.0);
      float power = (0.35 + 0.65 * energy) * min(1.0, energy * 4.0) * fade;
      seen += mix(body, edge, 0.18) * (glow + ray * 0.9) * power;
      seen += edge * (exp(-d * d * 4.0) * 0.8 + ray * exp(-d * 1.1) * 0.8) * power;
      seen += vec3(1.3 * exp(-d * d * 12.0) + 0.5 * ray * exp(-d * 2.5)) * (0.3 + 0.8 * energy) * min(1.0, energy * 3.0);
      o.rgb += pow(seen, vec3(1.75));

      // Dust, drifting outwards and gone before it gets far.
      if (fine > 0.0 && beacon < 0.5) {
        vec2 at = vec2(turn * 22.0, d * 3.4 - t * 0.22);
        vec2 cell = floor(at);
        cell.x = mod(cell.x, 22.0);
        float h = hash(vec3(cell, seed + 1.0)), g = hash(vec3(cell, seed + 6.0));
        vec2 q = (at - floor(at) - vec2(0.25 + 0.5 * h, 0.25 + 0.5 * g)) * vec2(d * TAU / 22.0, 1.0 / 3.4);
        float mote = smoothstep(0.012 + 0.022 * g, 0.006, length(q)) * step(0.72, h) * smoothstep(0.6, 1.0, d);
        add(o, mix(edge, vec3(1.0), 0.3), mote * (0.35 + 0.65 * g) * fine * power);
      }
    }

    // Guardian's rings lie flat around it and do not turn. Broken ones: see below.
    if (beacon > 0.5 && ringK > 2.5 && (ringK < 4.5 || ringK > 5.5)) {
      vec2 q = vec2(p.x, (p.y + 0.3) / 0.3);
      float r = length(q);
      // The near side is brighter.
      float near = 0.55 + 0.45 * smoothstep(0.6, -0.9, q.y / max(r, 0.01));
      float rings = line(r - 1.05, 0.012) * 0.45 + line(r - 1.6, 0.028) + line(r - 2.15, 0.012) * 0.4;
      rings += 0.22 * exp(-abs(r - 1.6) * 4.0);
      add(o, edge, rings * near * vLook.z * uRing.z * uContrast * (1.0 - smoothstep(2.2, 2.45, d)));
    }

    // Arrival, completion, a change of Guardian's state: one ring that leaves.
    if (vFx.x > 0.0) add(o, edge, 0.7 * (1.0 - vFx.x) * line(d - mix(0.8, 2.2, vFx.x), 0.03));

    float r = uRing.x, w = uRing.y * 0.5;
    if (inner > 0.5) {
      // Guardian's containment, closed around the agent: silver, whole but for its joints, and still.
      float joint = smoothstep(0.02, 0.035, abs(fract(turn * 6.0) - 0.5));
      vec3 cell = comb(p * 1.7);
      over(o, uGuard, (0.06 + 0.32 * (1.0 - smoothstep(0.0, 0.1, cell.x)) * step(0.85, d)) * (1.0 - step(r, d)));
      over(o, vec3(0.95), clamp(line(d - r, w * 1.5) * joint + 0.6 * line(d - r - 0.24, w * 0.5), 0.0, 1.0));
    } else if (ringK > 3.5 && ringK < 4.5) {
      // Alarm: marks close in around it, in the colour of its weight.
      over(o, vTone, clamp(line(d - r, w * 1.5) * step(0.07, abs(fract(turn * 4.0 + 0.5) - 0.5)), 0.0, 1.0));
      over(o, vTone, line(d - r - 0.28, w * 0.7) * step(0.34, abs(fract(turn * 4.0) - 0.5)));
    } else if (ringK > 5.5) {
      // The most serious: closed, twice.
      over(o, vTone, clamp(line(d - r, w * 1.8) + line(d - r - 0.28, w * 0.9), 0.0, 1.0));
    } else if (ringK > 4.5) {
      // Nothing holds it together: a few loose dashes.
      over(o, mix(edge, vTone, step(6.0, vMark.y) * (1.0 - step(6.5, vMark.y))), line(d - r, w) * step(0.36, abs(fract(turn * 9.0) - 0.5)) * vLook.z * uRing.z);
    }
    // Several agents in one: a ring around them, half in each one's colour.
    if (vLook.w > 0.5) over(o, mix(vEdge, vOther, step(0.0, p.x)), line(d - 1.45, 0.05) * step(0.12, abs(p.x)));
    // Keyboard focus.
    if (vFx.w > 0.5) over(o, vec3(1.0), line(d - 2.05, 0.05));

    // State sign, low on the right.
    if (vMark.y > 0.5) {
      float size = mix(0.74, 0.6, fine);
      vec2 q = (p - vec2(0.95, -0.95)) / size;
      float m = length(q);
      over(o, uDark, ink(m - 1.18));
      over(o, vTone, line(m - 1.05, 0.05) * 0.8);
      over(o, vTone, ink(badge(q, vMark.y)));
    }

    if (o.a + o.r + o.g + o.b < 0.0004) discard;
    // Premultiplied: what covers has alpha, what only shines has none.
    gl_FragColor = vec4(min(o.rgb, vec3(1.6)), o.a);
    #include <colorspace_fragment>
  }
`;

export const trailVertex = /* glsl */ `
  attribute vec3 aColor;
  attribute vec3 aHot;
  attribute vec3 aInk; // strength, side, and how far along, in widths
  varying vec3 vColor;
  varying vec3 vHot;
  varying vec3 vInk;
  void main() {
    vColor = aColor;
    vHot = aHot;
    vInk = aInk;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;
export const trailFragment = /* glsl */ `
  uniform float uOpacity;
  varying vec3 vColor;
  varying vec3 vHot;
  varying vec3 vInk;
  // One strand: it leaves the others the further back it is, and lies where the agent went.
  float strand(float y, float at, float thin) { float q = (y - at) * thin; return exp(-q * q); }
  void main() {
    float s = vInk.x, y = vInk.y, z = vInk.z;
    float open = min(1.0, (1.0 - s) * 1.7);
    float thread = strand(y, 0.0, 16.0) * pow(s, 1.3);
    float strands = strand(y, open * 0.55 * sin(z * 0.9), 17.0) + strand(y, open * 0.7 * sin(z * 0.63 + 2.1), 20.0) * 0.7
      + strand(y, open * 0.8 * sin(z * 0.47 + 4.4), 24.0) * 0.5;
    strands *= 1.1 * s * smoothstep(0.0, 0.2, 1.0 - s);
    float light = exp(-y * y * 7.0) * (1.0 - y * y) * (0.3 * s * s + 0.5 * pow(s, 5.0));
    // Dust that stays where it was shed.
    vec2 at = vec2(z * 3.2, y * 4.0);
    vec2 cell = floor(at);
    vec2 h = fract(sin(vec2(dot(cell, vec2(127.1, 311.7)), dot(cell, vec2(269.5, 183.3)))) * 43758.5453);
    vec2 q = (at - cell - 0.25 - 0.5 * h) * vec2(0.625, 1.0);
    float mote = step(0.6, h.x) * smoothstep(0.03 + 0.13 * h.y, 0.02, length(q)) * smoothstep(0.02, 0.4, s) * (0.35 + 0.65 * h.y);
    float all = thread + strands + light + mote;
    if (all < 0.004) discard;
    vec3 c = vColor * (light + strands * 0.8) + mix(vColor, vHot, 0.25 + 0.75 * s) * thread * 1.1
      + mix(vHot, vec3(1.0), s) * (pow(thread, 1.6) * pow(s, 3.0) + mote * 0.9);
    gl_FragColor = vec4(pow(c, vec3(1.45)), clamp(thread * s + light, 0.0, 1.0) * 0.2) * uOpacity;
    #include <colorspace_fragment>
  }
`;

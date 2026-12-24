/**
 * One flat square per core, always facing the viewer; everything on it is computed in the fragment shader, so a
 * core is two triangles whatever it shows, and stays sharp at every size. Lengths are in core radii.
 */
export const REACH = 2.3;

export const coreVertex = /* glsl */ `
  attribute vec3 aDeep;
  attribute vec3 aBody;
  attribute vec3 aEdge;
  attribute vec3 aOther;
  attribute vec3 aTone;
  attribute vec4 aLook; // energy, colour, ring opacity, turn
  attribute vec4 aMark; // glass, badge, ring, detail
  attribute vec4 aFx;   // ripple, pulse, seed, focus
  attribute vec4 aWind; // where its flames point: up at rest, behind it on the way; and whether several share it
  varying vec2 vP;
  varying vec3 vDeep; varying vec3 vBody; varying vec3 vEdge; varying vec3 vOther; varying vec3 vTone;
  varying vec4 vLook; varying vec4 vMark; varying vec4 vFx; varying vec3 vWind;
  void main() {
    vP = position.xy * ${REACH.toFixed(2)};
    vDeep = aDeep; vBody = aBody; vEdge = aEdge; vOther = aOther; vTone = aTone;
    vLook = aLook; vMark = aMark; vFx = aFx; vWind = aWind.xyz;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

export const coreFragment = /* glsl */ `
  uniform float uTime;
  uniform float uGlow;
  uniform float uFlame;
  uniform float uContrast;
  uniform vec4 uShell; // radius, thickness, opacity, -
  uniform vec4 uRing;  // radius, thickness, opacity, -
  uniform vec4 uOrbit; // radius, thickness, -, -
  uniform vec3 uGuard;
  uniform vec3 uDark;
  varying vec2 vP;
  varying vec3 vDeep; varying vec3 vBody; varying vec3 vEdge; varying vec3 vOther; varying vec3 vTone;
  varying vec4 vLook; varying vec4 vMark; varying vec4 vFx; varying vec3 vWind;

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
  // How far along an arc: 1 inside, soft at both ends. 'at' and 'span' in turns.
  float arc(float turn, float at, float span) {
    float x = abs(fract(turn - at + 0.5) - 0.5);
    return 1.0 - smoothstep(span * 0.5 - 0.06, span * 0.5, x);
  }

  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
  }
  // Thin bright crests: how energy tears and joins.
  float crest(vec3 p) { return 1.0 - abs(2.0 * noise(p) - 1.0); }

  // A small star of light, wider than it is high.
  float glint(vec2 p) { return 0.9 * exp(-length(p) * 9.0) + 0.7 * exp(-abs(p.x) * 9.0 - abs(p.y) * 40.0); }
  // A flat ring in space seen from its side: distance to it on screen, its turn, and whether it is in front.
  vec3 orbit(vec2 p, float lean, float tilt, float radius) {
    float c = cos(lean), s = sin(lean);
    vec2 q = vec2(c * p.x + s * p.y, -s * p.x + c * p.y);
    q.y /= tilt;
    return vec3(length(q) - radius, atan(q.y, q.x) / TAU, step(q.y, 0.0));
  }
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
    float turn = atan(p.y, p.x) / TAU;
    float energy = clamp(vLook.x + 0.2 * vFx.y, 0.0, 1.2);
    float keep = vLook.y;
    float fine = vMark.w;
    float glass = vMark.x;
    vec3 body = mix(vec3(dot(vBody, vec3(0.3, 0.55, 0.15))), vBody, keep);
    vec3 deep = mix(vec3(dot(vDeep, vec3(0.3, 0.55, 0.15))), vDeep, keep);
    vec3 edge = mix(vec3(dot(vEdge, vec3(0.333))) * 0.6, vEdge, keep);
    float z = sqrt(max(0.0, 1.0 - d * d));
    vec3 n = vec3(p, z);
    vec3 seed = vec3(vFx.z * 31.0, vFx.z * 17.0, 0.0);
    vec4 o = vec4(0.0);
    // Everything fades out before the edge of the square.
    float fade = 1.0 - smoothstep(1.2, ${REACH.toFixed(2)} * 0.98, d);
    fade *= fade;
    float out_ = max(0.0, d - 1.0);

    // What goes round it, behind the core first.
    float ringK = vMark.z;
    vec3 a1 = orbit(p, 0.42, 0.34, uOrbit.x);
    vec3 a2 = orbit(p, 0.66, 0.42, uOrbit.x * 0.88);
    if (glass > 0.5) { a1 = orbit(p, 0.16, 0.25, uOrbit.x); a2 = orbit(p, 0.16, 0.29, uOrbit.x * 1.1); }
    float width = uOrbit.y * 0.5;
    float round1 = 0.0, round2 = 0.0;
    if (ringK > 0.5 && ringK < 1.5) {
      // An agent's: loose arcs with a bright head, never a closed orbit.
      float along = fract(a1.y - vLook.w);
      round1 = line(a1.x, width) * smoothstep(0.0, 0.5, along) * (1.0 - smoothstep(0.62, 0.66, along)) * (1.0 + 1.5 * exp(-abs(along - 0.6) * 60.0)) + exp(-abs(a1.x) * 16.0 - abs(along - 0.6) * 45.0) * fade;
      along = fract(a2.y + 0.45 - vLook.w * 0.7);
      round2 = line(a2.x, width * 0.6) * smoothstep(0.0, 0.3, along) * (1.0 - smoothstep(0.38, 0.42, along)) * 0.7;
    } else if ((ringK > 2.5 && ringK < 4.5) || ringK > 5.5) {
      // Guardian's: one whole band and its echo.
      round1 = line(a1.x, width * 1.3) + 0.35 * exp(-abs(a1.x) * 22.0) * uGlow * fade;
      round2 = line(a2.x, width * 0.4) * 0.4;
      // Where the light catches it, always at the same two places.
      round1 += glint(p - vec2(0.52, -0.3)) + 0.6 * glint(p - vec2(1.32, 0.0));
    }
    vec3 light1 = mix(edge, vec3(1.0), 0.35), light2 = mix(vOther, edge, glass);
    round1 *= fine;
    round2 *= fine;
    float strong = (0.25 + 0.75 * vLook.z) * step(0.01, vLook.z) * uRing.z * uContrast;
    float hidden = 1.0 - step(d, 1.0);
    add(o, light1, round1 * strong * mix(hidden * 0.7, 0.0, a1.z));
    add(o, light2, round2 * strong * mix(hidden * 0.7, 0.0, a2.z));

    // Light around it.
    add(o, mix(body, edge, 0.15), uGlow * (0.05 + 0.7 * energy) * exp(-out_ * 6.5) * fade * mix(1.0, 0.4, glass));

    // Flames: the same energy, torn off by the wind it makes. None without energy, and none on glass.
    if (glass < 0.5 && energy > 0.02) {
      vec2 dir = p / max(d, 1e-3);
      float lee = 0.5 + 0.5 * dot(dir, vWind.xy);
      float t = uTime * 0.9;
      // Thinner the further out, and drawn along the wind.
      vec3 w = vec3(p * 2.2 - vWind.xy * t, t * 0.35) + seed;
      vec2 bend = vec2(noise(w), noise(w + 7.3)) - 0.5;
      vec2 at = p + bend * (0.25 + 0.7 * out_);
      vec2 cross_ = vec2(-vWind.y, vWind.x);
      vec3 q = vec3(dot(at, cross_) * 4.4, dot(at, vWind.xy) * 2.0 - t * 1.6, t * 0.4) + seed;
      float tear = 0.6 * crest(q) + 0.4 * crest(q * 2.3 + 3.1);
      float tongues = noise(vec3(dir * 2.1 + vec2(0.0, -t * 0.12), t * 0.25) + seed);
      float height = mix(0.3, 1.0, fine) * uFlame * energy * (0.34 + 0.2 * lee + 1.7 * lee * lee * tongues * tongues);
      float f = clamp((tear * 1.25 - out_ / max(height, 0.02)) * 1.3, 0.0, 1.0) * step(0.94, d) * (1.0 - smoothstep(1.7, 2.2, d));
      f = f * f * (3.0 - 2.0 * f);
      add(o, mix(body, edge, f * f * 0.7), f * (0.3 + 0.8 * f * f));
    }

    // Arrival, completion, a change of Guardian's state: one ring that leaves.
    if (vFx.x > 0.0) add(o, edge, 0.7 * (1.0 - vFx.x) * line(d - mix(1.0, 2.1, vFx.x), 0.03));

    float disc = ink(d - 1.0);
    if (disc > 0.0) {
      vec3 c;
      float rim = pow(1.0 - z, 3.0);
      if (glass < 0.5) {
        // Currents on a dark, deep ball: broad ones bend the fine ones, and the brightest crests are nearly white.
        vec3 s = n * 2.3 + seed + vec3(0.0, uTime * 0.05, uTime * 0.09);
        vec3 bend = vec3(noise(s), noise(s + 5.2), noise(s + 9.7)) - 0.5;
        float broad = 0.6 * noise(s * 1.1 + bend * 1.6 + 2.0) + 0.4 * noise(s * 2.6 + bend * 2.0);
        float vein = crest(s * 1.3 + bend * 2.2);
        float fray = crest(s * 3.1 + bend * 5.0);
        float dust = crest(s * 7.0 + bend * 7.0);
        float where_ = smoothstep(0.25, 0.68, broad);
        float heat = where_ * (0.8 * pow(vein, 5.0) + 0.7 * pow(fray, 5.0) * (0.5 + vein)) + (0.16 + 0.3 * where_) * pow(dust, 4.0) * fine;
        float live = 0.2 + 0.8 * clamp(energy, 0.0, 1.0);
        c = mix(deep, body * 0.5, 0.75 * where_ * (0.35 + 0.65 * vein)) * (0.4 + 0.8 * live);
        c += body * smoothstep(0.08, 0.55, heat) * live;
        c += edge * smoothstep(0.35, 0.9, heat) * live;
        c += vec3(1.0) * smoothstep(0.75, 1.25, heat) * energy;
        c += mix(body, edge, 0.4) * (rim * 1.1 + 0.3 * pow(1.0 - z, 1.4)) * (0.15 + live * step(0.02, energy));
      } else {
        // Glass: dark and clear in the middle, a honeycomb in its wall, light at the rim and caught below and above.
        vec2 flat_ = n.xy / (0.62 + 0.55 * z);
        // Not quite regular: grown, not printed.
        flat_ += 0.09 * vec2(noise(vec3(flat_ * 3.0, 1.0)), noise(vec3(flat_ * 3.0, 5.0)));
        vec3 cell = comb(flat_ * 3.1 + vec2(0.2, 0.1));
        float wall = (1.0 - smoothstep(0.0, 0.025 + 1.5 * fwidth(flat_.x) * 3.1, cell.x)) * mix(0.3, 1.0, fine) * (0.35 + 0.9 * noise(vec3(flat_ * 1.8, 2.0 + uTime * 0.1)));
        float lit = hash(vec3(cell.yz, 3.0));
        lit = smoothstep(0.55, 1.0, lit) * (0.6 + 0.4 * sin(uTime * 0.6 + lit * 40.0));
        c = deep + body * (0.03 + 0.09 * z * (0.4 + 0.6 * energy)) + body * lit * 0.16 * energy;
        c += mix(body, edge, 0.5) * wall * (0.12 + 0.45 * energy);
        c += edge * (rim * 0.9 + 0.12 * pow(1.0 - z, 1.3)) * (0.35 + 0.75 * energy);
        c += edge * exp(-dot(p - vec2(0.1, -0.74), p - vec2(0.1, -0.74)) * 9.0) * 0.8 * energy;
        c += edge * exp(-dot(p - vec2(-0.12, 0.78), p - vec2(-0.12, 0.78)) * 14.0) * 0.7 * (0.3 + 0.7 * energy);
      }
      // From the map's own distance it is an orb: clear light, brightest at its lit side and its edge.
      vec3 orb = mix(deep, body, 0.35 + 0.5 * z) * (0.45 + 0.55 * energy) + body * rim * (0.5 + energy);
      orb = mix(orb, edge, (0.25 + 0.6 * energy) * exp(-dot(p - vec2(-0.22, 0.26), p - vec2(-0.22, 0.26)) * 2.6));
      orb += vec3(1.0) * exp(-dot(p - vec2(-0.3, 0.36), p - vec2(-0.3, 0.36)) * 9.0) * (0.12 + 0.6 * energy);
      over(o, mix(orb, c, fine), disc);
    }
    // The skin: a hard line of light where the ball ends.
    float skin = (line(d - uShell.x + uShell.y, uShell.y * 0.5) + 0.35 * exp(-abs(d - 1.0) * 18.0)) * (0.45 + 0.9 * noise(vec3(p * 1.7, 4.0) + seed));
    add(o, mix(edge, vec3(1.0), 0.3 * energy), skin * uShell.z * (0.16 + 0.6 * energy) * uContrast);

    // The near side of what goes round, over the core.
    add(o, light1, round1 * strong * a1.z);
    add(o, light2, round2 * strong * a2.z);

    if (ringK > 1.5) {
      float r = uRing.x, w = uRing.y * 0.5;
      if (ringK < 2.5) {
        // Guardian's containment, closed around the agent: silver, whole but for its joints, and still.
        float joint = smoothstep(0.02, 0.035, abs(fract(turn * 6.0) - 0.5));
        float inside = 1.0 - step(r, d);
        vec3 cell = comb(p * 1.7);
        over(o, uGuard, (0.07 + 0.3 * (1.0 - smoothstep(0.0, 0.08, cell.x)) * step(1.02, d)) * inside);
        over(o, vec3(0.95), clamp(line(d - r, w * 1.5) * joint + 0.6 * line(d - r - 0.2, w * 0.5), 0.0, 1.0));
      } else if (ringK < 3.5) {
        // Watch: a fine dotted circle, and close up a few separate marks.
        add(o, edge, (1.0 - fine) * line(d - 1.95, 0.02) * strong * (0.35 + 0.65 * step(0.22, abs(fract(turn * 30.0) - 0.5))) * (0.5 + 0.5 * noise(vec3(p * 2.0, 1.0))));
        add(o, edge, fine * line(d - r * 1.12, w * 0.6) * strong * (arc(turn, 0.25, 0.2) + arc(turn, 0.42, 0.12) + arc(turn, 0.88, 0.1) + arc(turn, 0.66, 0.1)));
      } else if (ringK < 4.5) {
        // Alarm: the marks close in and thicken, in the colour of its weight.
        over(o, vTone, clamp(line(d - r, w * 1.5) * step(0.07, abs(fract(turn * 4.0 + 0.5) - 0.5)), 0.0, 1.0));
        over(o, vTone, line(d - r - 0.24, w * 0.7) * step(0.34, abs(fract(turn * 4.0) - 0.5)));
      } else if (ringK > 5.5) {
        // The most serious: closed, twice.
        over(o, vTone, clamp(line(d - r, w * 1.8) + line(d - r - 0.24, w * 0.9), 0.0, 1.0));
      } else {
        // Nothing holds it together: a few loose dashes.
        over(o, mix(edge, vTone, step(6.0, vMark.y) * (1.0 - step(6.5, vMark.y))), line(d - r, w) * step(0.36, abs(fract(turn * 9.0) - 0.5)) * strong);
      }
    }
    // Several agents in one: a second skin, half in each one's colour.
    if (vWind.z > 0.5) over(o, mix(vEdge, vOther, step(0.0, p.x)), line(d - 1.38, 0.07) * step(0.06, abs(p.x)));
    // Keyboard focus.
    if (vFx.w > 0.5) over(o, vec3(1.0), line(d - 1.95, 0.045));

    // State sign, low on the right.
    if (vMark.y > 0.5) {
      float size = mix(0.74, 0.52, fine);
      vec2 q = (p - vec2(0.9, -0.9)) / size;
      float r = length(q);
      over(o, uDark, ink(r - 1.18));
      over(o, vTone, line(r - 1.05, 0.05) * 0.8);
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
  void main() {
    float s = vInk.x, y = abs(vInk.y);
    // A white-hot thread, the light around it, and sparks that stay where they were shed.
    float thread = exp(-y * y * 70.0) * pow(s, 1.1);
    // Widest and brightest just behind the core.
    float light = exp(-y * y * mix(16.0, 5.0, s)) * (1.0 - y * y) * (0.18 * s + 0.75 * pow(s, 5.0));
    vec2 at = vec2(vInk.z * 5.0, vInk.y * 5.0);
    vec2 cell = floor(at);
    vec2 h = fract(sin(vec2(dot(cell, vec2(127.1, 311.7)), dot(cell, vec2(269.5, 183.3)))) * 43758.5453);
    vec2 q = at - cell - 0.25 - 0.5 * h;
    float spark = step(0.62, h.x) * smoothstep(0.2, 0.0, length(q * vec2(0.6, 1.0))) * (1.0 - y) * smoothstep(0.05, 0.5, s) * (0.5 + 0.5 * h.y);
    vec3 c = vColor * light + mix(vColor, vHot, s) * thread + vHot * (pow(thread, 1.5) * pow(s, 3.0) * 0.7 + spark * 0.9);
    float a = clamp(light + thread, 0.0, 1.0) * 0.35;
    if (thread + light + spark < 0.004) discard;
    gl_FragColor = vec4(c, a) * uOpacity;
    #include <colorspace_fragment>
  }
`;

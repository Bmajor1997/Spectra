/**
 * One flat square per core, always facing the viewer. A core is only light: a white heart, its colour around it, and
 * nothing solid. Lengths are in core radii.
 */
export const REACH = 2.5;

export const coreVertex = /* glsl */ `
  attribute vec3 aBody;
  attribute vec3 aHot;
  attribute vec3 aOther;
  attribute vec3 aTone;
  attribute vec4 aLook; // energy, colour, whether several share it, whether Guardian holds it
  attribute vec4 aFx;   // flash, pulse, seed, state sign
  varying vec2 vP;
  varying vec3 vBody; varying vec3 vHot; varying vec3 vOther; varying vec3 vTone;
  varying vec4 vLook; varying vec4 vFx;
  void main() {
    vP = position.xy * ${REACH.toFixed(2)};
    vBody = aBody; vHot = aHot; vOther = aOther; vTone = aTone;
    vLook = aLook; vFx = aFx;
    gl_Position = projectionMatrix * modelViewMatrix * instanceMatrix * vec4(position, 1.0);
  }
`;

export const coreFragment = /* glsl */ `
  uniform float uTime;
  uniform float uGlow;
  uniform float uLife;
  uniform vec3 uDark;
  varying vec2 vP;
  varying vec3 vBody; varying vec3 vHot; varying vec3 vOther; varying vec3 vTone;
  varying vec4 vLook; varying vec4 vFx;

  // Covered (1) or not (0), one pixel soft whatever the size.
  float ink(float d) { float w = max(fwidth(d), 1e-4); return 1.0 - smoothstep(-0.7 * w, 0.7 * w, d); }
  // A line of this half width, never thinner than a pixel can show.
  float line(float d, float half_) { float w = max(fwidth(d), 1e-4); return 1.0 - smoothstep(half_, half_ + 1.2 * w, abs(d)); }
  void over(inout vec4 o, vec3 c, float a) { o.rgb = c * a + o.rgb * (1.0 - a); o.a = a + o.a * (1.0 - a); }
  float seg(vec2 p, vec2 a, vec2 b) { vec2 q = p - a, e = b - a; return length(q - e * clamp(dot(q, e) / dot(e, e), 0.0, 1.0)); }
  float box(vec2 p, vec2 b) { vec2 q = abs(p) - b; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0); }

  float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
  float noise(vec3 x) {
    vec3 i = floor(x), f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
               mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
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
    float edge = length(p);
    // The corners of the square show nothing.
    if (edge > ${(REACH * 0.97).toFixed(2)}) discard;
    float energy = clamp(vLook.x + 0.16 * vFx.y + 0.25 * vFx.x, 0.0, 1.3);
    float shared = step(0.5, vLook.z);
    // Several agents in one: two hearts, each in its agent's colour.
    float side = step(0.0, p.x);
    vec2 q = p - vec2((side * 2.0 - 1.0) * 0.42 * shared, 0.0);
    float d = length(q);
    // It wavers like something burning, more so the more it does.
    float t = uTime + vFx.z * 31.0;
    float life = uLife * min(1.0, energy);
    d *= 1.0 + life * 0.5 * (noise(vec3(q / max(d, 1e-3) * 1.2, t * 0.5)) - 0.5) * smoothstep(0.15, 0.9, d);
    float light = energy * (1.0 + life * 0.35 * (noise(vec3(t * 1.1, vFx.z * 9.0, 0.5)) - 0.5));
    vec3 body = mix(vBody, vOther, shared * side);
    float grey = dot(body, vec3(0.3, 0.55, 0.15));
    body = mix(vec3(grey), body, vLook.y);
    vec3 hot = mix(vHot, body, shared * 0.5);
    hot = mix(vec3(dot(hot, vec3(0.333))), hot, vLook.y);

    float fade = 1.0 - smoothstep(1.0, ${REACH.toFixed(2)} * 0.97, edge);
    // Held: its light does not leave it.
    fade *= 1.0 - 0.85 * vLook.w * smoothstep(0.7, 1.15, edge);
    // Mixed as the eye sees it, and only then turned into light: this keeps the colour in the faint parts.
    vec3 seen = body * (uGlow * exp(-d * 1.9) * 0.95 + exp(-d * d * 3.4) * 0.75) * light * fade;
    seen += hot * exp(-d * d * 7.0) * 0.8 * light;
    seen += vec3(1.5 * exp(-d * d * 17.0)) * light;
    vec4 o = vec4(pow(seen, vec3(1.75)), 0.0);

    // State sign, low on the right.
    if (vFx.w > 0.5) {
      vec2 b = (p - vec2(1.0, -1.0)) / 0.64;
      float m = length(b);
      over(o, uDark, ink(m - 1.18));
      over(o, vTone, line(m - 1.05, 0.05) * 0.8);
      over(o, vTone, ink(badge(b, vFx.w)));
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
/** A comet's tail: brightest at the agent, thinner and fainter the longer ago it was there. */
export const trailFragment = /* glsl */ `
  uniform float uOpacity;
  varying vec3 vColor;
  varying vec3 vHot;
  varying vec3 vInk;
  void main() {
    float s = vInk.x, y = vInk.y;
    // Uneven where it was shed, and it stays so: the light lies still while it goes out.
    float grain = 1.0 + 0.16 * sin(vInk.z * 1.7) * sin(vInk.z * 0.73 + 1.3) * (1.0 - s);
    float soft = exp(-y * y * 5.0) * (1.0 - y * y);
    float thread = exp(-y * y * 60.0);
    vec3 c = (vColor * soft * 0.75 * s + vHot * thread * 0.7 * s * s + vec3(thread * 0.55 * pow(s, 5.0))) * grain;
    if (c.r + c.g + c.b < 0.006) discard;
    gl_FragColor = vec4(pow(c, vec3(1.75)), 0.0) * uOpacity;
    #include <colorspace_fragment>
  }
`;

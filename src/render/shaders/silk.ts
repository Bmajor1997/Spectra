/**
 * Radiant Amber Silk.
 *
 * Luminosity varies *in place*: each filament is divided into a few
 * stationary patches whose brightness oscillates on independent 3–6 s cycles.
 * Phase depends on (seed, patch) and never on (t − time), so nothing travels
 * along the filament — no flowing energy, no dashed highlights.
 *
 * Per-node reveal (R), heat (G) and contextual emphasis (B) are sampled from a data texture so that
 * semantic-zoom transitions and local reactive illumination near active
 * stars stay on the GPU.
 */
export const silkVertex = /* glsl */ `
  attribute vec3 aTangent;
  attribute vec4 aParams;   // side, t, seed, width
  attribute vec2 aEnds;     // parent index, child index
  uniform sampler2D uNodeTex;
  uniform float uTexWidth;
  uniform float uWidthScale;
  varying float vSide;
  varying float vT;
  varying float vSeed;
  varying float vReveal;
  varying float vHeat;
  varying float vDepth;
  varying float vEmphasis;

  vec4 nodeData(float i) {
    float x = mod(i, uTexWidth);
    float y = floor(i / uTexWidth);
    ivec2 size = textureSize(uNodeTex, 0);
    return texture2D(uNodeTex, (vec2(x, y) + 0.5) / vec2(size));
  }

  void main() {
    vec4 parent = nodeData(aEnds.x);
    vec4 child = nodeData(aEnds.y);
    vReveal = min(parent.r, child.r);
    vHeat = mix(parent.g, child.g, aParams.y);
    // A filament is as prominent as the star it leads to.
    vEmphasis = child.b;
    vec4 mv = modelViewMatrix * vec4(position, 1.0);
    vec3 tanV = normalize((modelViewMatrix * vec4(aTangent, 0.0)).xyz);
    vec3 viewDir = normalize(-mv.xyz);
    vec3 side = normalize(cross(tanV, viewDir));
    // Taper toward the child; keep a minimum on-screen width so distant
    // filaments stay as fine threads rather than vanishing or aliasing.
    float taper = mix(1.0, 0.62, aParams.y);
    float w = aParams.w * uWidthScale * taper * max(1.0, -mv.z * 0.0042 / max(aParams.w, 0.001));
    mv.xyz += side * aParams.x * w * vReveal;
    vSide = aParams.x;
    vT = aParams.y;
    vSeed = aParams.z;
    vDepth = -mv.z;
    gl_Position = projectionMatrix * mv;
  }
`;

export const silkFragment = /* glsl */ `
  uniform float uTime;
  uniform float uPulse;
  uniform float uAmbient;   // ~0.25–0.40 of maximum
  uniform float uGlow;
  uniform float uFar;
  uniform vec3 uCore;
  uniform vec3 uSilk;
  uniform vec3 uBronze;
  varying float vSide;
  varying float vT;
  varying float vSeed;
  varying float vReveal;
  varying float vHeat;
  varying float vDepth;
  varying float vEmphasis;

  float hash(float n) { return fract(sin(n * 127.1 + 311.7) * 43758.5453); }

  void main() {
    if (vReveal < 0.01) discard;
    float a = abs(vSide);
    // Fine luminous core + subtle layered illumination.
    float core = exp(-a * a * 38.0);
    float layer = exp(-a * a * 5.0) * 0.32;

    // Stationary luminosity patches (in place, never travelling).
    float patches = 3.0;
    float x = vT * patches + vSeed * 7.0;
    float i0 = floor(x);
    float f = smoothstep(0.0, 1.0, fract(x));
    float p0 = hash(i0 + vSeed * 91.0);
    float p1 = hash(i0 + 1.0 + vSeed * 91.0);
    float per0 = 3.0 + 3.0 * hash(i0 * 3.1 + vSeed * 13.0);
    float per1 = 3.0 + 3.0 * hash((i0 + 1.0) * 3.1 + vSeed * 13.0);
    float w0 = 0.5 + 0.5 * sin(6.2831853 * (uTime / per0 + p0));
    float w1 = 0.5 + 0.5 * sin(6.2831853 * (uTime / per1 + p1));
    float breathing = mix(w0, w1, f);
    // Fine material variation, fixed in space.
    float grain = 0.9 + 0.1 * sin(vT * 41.0 + vSeed * 17.0) * sin(vT * 13.0 + vSeed * 5.0);

    float lum = uAmbient * (1.0 + uPulse * 0.55 * (breathing - 0.5)) * grain;
    // Adaptive prominence: context recedes, never disappears.
    lum *= mix(0.22, 1.0, vEmphasis);
    lum += vHeat * 0.75;
    // Depth-dependent brightness and softness.
    float far = smoothstep(uFar * 0.12, uFar, vDepth);
    lum *= mix(1.0, 0.38, far);
    float soft = mix(core, core * 0.6 + layer * 0.8, far);

    vec3 col = mix(uBronze, uSilk, 0.6) * layer * 1.4 + mix(uSilk, uCore, 0.45 + 0.55 * vHeat) * soft;
    // Additive, premultiplied: luminance is applied exactly once.
    gl_FragColor = vec4(col * lum * uGlow * vReveal, 1.0);
  }
`;

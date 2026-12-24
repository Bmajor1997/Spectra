import { riskFragment, riskVertex } from './risk';

/**
 * Star material: a genuinely spherical, softly self-luminous body.
 *
 * Pulsation modulates *brightness only*; the sphere's geometric radius is
 * constant (aRadius), satisfying the "fixed physical size" requirement.
 * aReveal animates ignition/dissolution when semantic zoom changes what is
 * shown. aHeat (0..1) blends in radiant amber when an agent is active on the
 * star; it is zero until real events drive it. aEmphasis (0..1) is contextual
 * prominence (focus trail, Focus mode). aState marks problems: 1 warning,
 * 2 error, 3 resolved — tinting the light, never changing the star's size.
 * aRisk is an open security risk (see ./risk): the star itself turns red and pulses, above all of these.
 */
export const starVertex = /* glsl */ `
  attribute float aRadius;
  attribute float aPhase;
  attribute float aPeriod;
  attribute float aReveal;
  attribute float aHeat;
  attribute float aTier;
  attribute float aEmphasis;
  attribute float aState;
  uniform float uStarScale;
${riskVertex}
  varying float vEmphasis;
  varying float vState;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vPhase;
  varying float vPeriod;
  varying float vReveal;
  varying float vHeat;
  varying float vTier;
  varying float vDepth;
  void main() {
    // Constant world radius, but never smaller than ~1.5 px on screen so
    // distant stars remain legible at overview zoom.
    vec4 centerMv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float minR = -centerMv.z * 0.0016 * (0.6 + 0.4 * aTier);
    float r = max(aRadius, minR) * uStarScale * mix(0.55, 1.0, smoothstep(0.0, 1.0, aReveal));
    vec4 mv = centerMv + modelViewMatrix * vec4(position * r, 0.0);
    vNormal = normalize(normalMatrix * position);
    vView = normalize(-mv.xyz);
    vPhase = aPhase; vPeriod = aPeriod; vReveal = aReveal; vHeat = aHeat; vTier = aTier;
    vEmphasis = aEmphasis; vState = aState;
    vDepth = -mv.z;
    risk(-centerMv.z);
    gl_Position = projectionMatrix * mv;
    // Hidden stars are culled before rasterisation.
    if (aReveal < 0.005) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

export const starFragment = /* glsl */ `
  uniform float uTime;
  uniform float uPulse;      // 0 disables pulsation (reduced motion / paused)
  uniform vec3 uAmber;
  uniform float uFar;
  uniform vec3 uWarning;
  uniform vec3 uError;
  uniform vec3 uVerified;
  vec3 stateColor(float s) {
    return s < 1.5 ? uWarning : s < 2.5 ? uError : uVerified;
  }
${riskFragment}
  varying float vEmphasis;
  varying float vState;
  varying vec3 vNormal;
  varying vec3 vView;
  varying float vPhase;
  varying float vPeriod;
  varying float vReveal;
  varying float vHeat;
  varying float vTier;
  varying float vDepth;
  void main() {
    if (vReveal < 0.01) discard;
    float ndv = clamp(dot(normalize(vNormal), normalize(vView)), 0.0, 1.0);
    // Proton-like body: a hot white core that cools slightly toward the limb,
    // whose edge dissolves into the halo instead of ending in a hard rim.
    float core = pow(ndv, 2.2);
    float body = 0.62 + 0.55 * core;
    float edge = smoothstep(0.0, 0.42, ndv);
    // Independent, restrained white pulsation (brightness only).
    float wave = sin(6.2831853 * uTime / vPeriod + vPhase);
    float pulse = 1.0 + uPulse * (0.16 + 0.05 * vTier) * wave;
    vec3 hot = vec3(1.0, 0.99, 0.97);
    vec3 cool = vec3(0.86, 0.85, 0.84);
    vec3 col = mix(cool, hot, core);
    col = mix(col, uAmber, vHeat * 0.85);
    if (vState > 0.5) col = mix(col, stateColor(vState), 0.7);
    col *= body * pulse * mix(0.4, 1.0, vEmphasis);
    // Atmospheric depth: distant stars recede gently.
    float fade = mix(1.0, 0.55, smoothstep(uFar * 0.15, uFar, vDepth));
    // No white in it: a pale red would be another colour. What is far away recedes, but not a risk.
    col = mix(col * fade, vRisk * (0.5 + 0.35 * core + 0.4 * vBeat), vRisky);
    gl_FragColor = vec4(col, vReveal * edge);
  }
`;

/** Camera-facing halo: the restrained, physically suggestive glow. */
export const haloVertex = /* glsl */ `
  attribute float aRadius;
  attribute float aPhase;
  attribute float aPeriod;
  attribute float aReveal;
  attribute float aHeat;
  attribute float aEmphasis;
  attribute float aState;
  uniform float uStarScale;
${riskVertex}
  varying float vEmphasis;
  varying float vState;
  varying vec2 vUv;
  varying float vPhase;
  varying float vPeriod;
  varying float vReveal;
  varying float vHeat;
  varying float vDepth;
  void main() {
    vec4 center = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    float size = max(aRadius, -center.z * 0.0016) * uStarScale * (7.0 + 4.0 * aHeat);
    // Only the light has a least size on screen, never the star.
    size = max(size, 2.0 * risk(-center.z));
    center.xy += position.xy * size;
    vUv = position.xy;
    vPhase = aPhase; vPeriod = aPeriod; vReveal = aReveal; vHeat = aHeat;
    vEmphasis = aEmphasis; vState = aState;
    vDepth = -center.z;
    gl_Position = projectionMatrix * center;
    if (aReveal < 0.005) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
  }
`;

export const haloFragment = /* glsl */ `
  uniform float uTime;
  uniform float uPulse;
  uniform float uGlow;
  uniform vec3 uAmber;
  uniform float uFar;
  uniform vec3 uWarning;
  uniform vec3 uError;
  uniform vec3 uVerified;
  vec3 stateColor(float s) {
    return s < 1.5 ? uWarning : s < 2.5 ? uError : uVerified;
  }
${riskFragment}
  varying float vEmphasis;
  varying float vState;
  varying vec2 vUv;
  varying float vPhase;
  varying float vPeriod;
  varying float vReveal;
  varying float vHeat;
  varying float vDepth;
  void main() {
    float d = length(vUv) * 2.0;
    if (d > 1.0 || vReveal < 0.01) discard;
    // Two-lobe falloff: tight inner glow plus a faint wide scatter.
    float g = exp(-d * d * 18.0) * 0.5 + exp(-d * d * 4.0) * 0.09;
    float wave = sin(6.2831853 * uTime / vPeriod + vPhase);
    float pulse = 1.0 + uPulse * 0.3 * wave;
    vec3 col = mix(vec3(1.0, 0.97, 0.92), uAmber, vHeat);
    if (vState > 0.5) col = mix(col, stateColor(vState), 0.8);
    g *= mix(0.3, 1.0, vEmphasis);
    float fade = mix(1.0, 0.35, smoothstep(uFar * 0.15, uFar, vDepth));
    vec3 calm = col * g * pulse * uGlow * fade;
    vec3 red = vRisk * (exp(-d * d * 16.0) * 1.1 + exp(-d * d * 4.5) * 0.55) * (1.0 - d * d) * vBeat * max(uGlow, 0.7);
    gl_FragColor = vec4(mix(calm, red, vRisky) * vReveal, 1.0);
  }
`;

import * as THREE from 'three';
import { core, palette, type CoreIdentity } from '../../theme';
import type { Trail } from '../../scene/flight';
import type { Look } from './look';
import { REACH, coreFragment, coreVertex, trailFragment, trailVertex } from './shader';

const VEC3 = ['aBody', 'aHot', 'aOther', 'aTone'] as const;
const VEC4 = ['aLook', 'aFx'] as const;

const cache = new Map<string, THREE.Color>();
/**
 * Colours are few and used every frame: each is parsed once. Light is mixed as the eye sees it (see the shader), so its
 * colours are taken as they are written: converted, orange would come out red, which is security's.
 */
function rgb(hex: string, light = true): THREE.Color {
  const key = `${light}${hex}`;
  let c = cache.get(key);
  if (!c) cache.set(key, (c = light ? new THREE.Color().setStyle(hex, THREE.LinearSRGBColorSpace) : new THREE.Color(hex)));
  return c;
}

export interface CoreSpec {
  at: THREE.Vector3;
  /** World radius. */
  r: number;
  who: CoreIdentity;
  /** The other identity in a group: its second heart has that colour. */
  other?: CoreIdentity;
  look: Look;
  energy: number;
  /** 1 as it arrives or completes, then gone. */
  flash: number;
  pulse: number;
  seed: number;
  /** It stands for several agents. */
  shared?: boolean;
}

/** Cores drawn together: one geometry, one material, one draw call, and no allocation per frame. */
export class CoreField {
  readonly mesh: THREE.InstancedMesh;
  readonly uniforms = {
    uTime: { value: 0 },
    uGlow: { value: core.glow as number },
    uLife: { value: core.life as number },
    uDark: { value: new THREE.Color(palette.obsidian) },
  };
  private scale = new THREE.Vector3();
  private matrix = new THREE.Matrix4();
  private attributes: Record<string, THREE.InstancedBufferAttribute> = {};

  constructor(capacity: number) {
    // From -1 to 1, in units of REACH.
    const geometry = new THREE.PlaneGeometry(2, 2);
    for (const [names, size] of [
      [VEC3, 3],
      [VEC4, 4],
    ] as const)
      for (const name of names) {
        const a = new THREE.InstancedBufferAttribute(new Float32Array(capacity * size), size);
        a.setUsage(THREE.DynamicDrawUsage);
        geometry.setAttribute(name, (this.attributes[name] = a));
      }
    const material = new THREE.ShaderMaterial({
      vertexShader: coreVertex,
      fragmentShader: coreFragment,
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.InstancedMesh(geometry, material, capacity);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 6;
    this.mesh.count = 0;
  }

  put(i: number, s: CoreSpec, facing: THREE.Quaternion) {
    const half = s.r * REACH;
    this.mesh.setMatrixAt(i, this.matrix.compose(s.at, facing, this.scale.set(half, half, half)));
    const a = this.attributes;
    const colour = (name: string, hex: string, light = true) => {
      const c = rgb(hex, light);
      a[name].setXYZ(i, c.r, c.g, c.b);
    };
    colour('aBody', s.who.body);
    colour('aHot', s.who.hot);
    colour('aOther', (s.other ?? s.who).body);
    colour('aTone', s.look.tone, false);
    a.aLook.setXYZW(i, s.energy, s.look.colour, s.shared ? 1 : 0, s.look.held ? 1 : 0);
    a.aFx.setXYZW(i, s.flash, s.pulse, s.seed, s.look.badge);
  }

  /** Draw the first `count` cores put since the last frame. */
  commit(count: number) {
    this.mesh.count = count;
    this.mesh.instanceMatrix.needsUpdate = true;
    for (const a of Object.values(this.attributes)) a.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.dispose();
  }
}

/** Every trail in one ribbon mesh of fixed size, facing the viewer. */
export class TrailField {
  readonly mesh: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private position: THREE.BufferAttribute;
  private colour: THREE.BufferAttribute;
  private hot: THREE.BufferAttribute;
  private inkOf: THREE.BufferAttribute;
  private index: THREE.BufferAttribute;
  private point = 0;
  private quads = 0;
  private a = new THREE.Vector3();
  private b = new THREE.Vector3();
  private side = new THREE.Vector3();
  private view = new THREE.Vector3();

  constructor(private capacity: number) {
    const updatable = <T extends THREE.BufferAttribute>(x: T) => (x.setUsage(THREE.DynamicDrawUsage), x);
    this.position = updatable(new THREE.BufferAttribute(new Float32Array(capacity * 6), 3));
    this.colour = updatable(new THREE.BufferAttribute(new Float32Array(capacity * 6), 3));
    this.hot = updatable(new THREE.BufferAttribute(new Float32Array(capacity * 6), 3));
    this.inkOf = updatable(new THREE.BufferAttribute(new Float32Array(capacity * 6), 3));
    this.index = updatable(new THREE.BufferAttribute(new Uint16Array(capacity * 6), 1));
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', this.position);
    geometry.setAttribute('aColor', this.colour);
    geometry.setAttribute('aHot', this.hot);
    geometry.setAttribute('aInk', this.inkOf);
    geometry.setIndex(this.index);
    geometry.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(
      geometry,
      new THREE.ShaderMaterial({
        vertexShader: trailVertex,
        fragmentShader: trailFragment,
        uniforms: { uOpacity: { value: core.trailOpacity as number } },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
      }),
    );
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    this.mesh.raycast = () => {};
  }

  begin() {
    this.point = this.quads = 0;
  }

  /** A ribbon through the trail, about `width` wide; its light narrows and fades behind the agent. */
  put(points: ReturnType<Trail['read']>, who: CoreIdentity, width: number, eye: THREE.Vector3) {
    if (points.length < 2 || this.point + points.length > this.capacity) return;
    const c = rgb(who.body);
    const hot = rgb(who.hot);
    points.forEach((p, i) => {
      const before = points[Math.max(0, i - 1)];
      const after = points[Math.min(points.length - 1, i + 1)];
      this.a.set(p.x, p.y, p.z);
      this.b.set(after.x - before.x, after.y - before.y, after.z - before.z);
      this.side.crossVectors(this.b, this.view.copy(eye).sub(this.a)).normalize();
      const half = width * 0.5 * (0.22 + 0.78 * p.strength);
      for (const s of [-1, 1]) {
        const v = this.point * 2 + (s + 1) / 2;
        this.position.setXYZ(
          v,
          p.x + this.side.x * half * s,
          p.y + this.side.y * half * s,
          p.z + this.side.z * half * s,
        );
        this.colour.setXYZ(v, c.r, c.g, c.b);
        this.hot.setXYZ(v, hot.r, hot.g, hot.b);
        this.inkOf.setXYZ(v, p.strength, s, p.along / width);
      }
      if (i > 0) {
        const v = this.point * 2;
        const k = this.quads++ * 6;
        const to = this.index.array;
        to[k] = v - 2;
        to[k + 1] = to[k + 4] = v - 1;
        to[k + 2] = to[k + 3] = v;
        to[k + 5] = v + 1;
      }
      this.point++;
    });
  }

  commit() {
    this.mesh.geometry.setDrawRange(0, this.quads * 6);
    this.mesh.visible = this.quads > 0;
    if (!this.quads) return;
    for (const x of [this.position, this.colour, this.hot, this.inkOf, this.index]) x.needsUpdate = true;
  }

  dispose() {
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}

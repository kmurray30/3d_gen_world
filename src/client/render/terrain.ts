/**
 * The ground of a world with terrain: a height-grid mesh (the same triangles the engine walks on) coloured by a
 * painted map (grass, sand banks, dirt roads, footpaths, the plaza) times a fine crayon detail tile, shaded by
 * slope through vertex colours, with an ink line where it meets the water. Water is one flat translucent sheet at
 * the water level: wherever the ground dips under it, there is a river or a pond.
 */
import * as THREE from 'three';
import type { TerrainField } from '../../shared/terrain/field';
import { fbm } from '../../shared/terrain/noise';
import { injectTint, tinted } from './tint';

const LIGHT_DIR = new THREE.Vector3(0.45, 0.8, 0.55).normalize();
/** 1 in the cel look: the ground's slope shading is flattened to a faint hint, so the ground reads as flat colour
 *  behind the cel figures instead of soft dark smudges (two hard tones were tried: the terrain's big triangles
 *  showed as straight-edged wedges); its colours are painted in flat patches with clean edges and drawn crisp up
 *  close, without the crayon grain; 0 keeps the soft paper shading. Shared by every terrain. */
export const TERRAIN_CEL = { value: 0 };
/** Cel ground: flat ground's shade, and how much of the slope shading is kept around it. */
const CEL_GROUND_FLAT = 0.94, CEL_GROUND_KEEP = 0.35;
/** The painted map covers this square (metres either side of the centre); the hills beyond are plain rim green. */
const PAINT_HALF_DEFAULT = 84;

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const mix = (a: number[], b: number[], t: number) => a.map((v, i) => v + (b[i] - v) * Math.max(0, Math.min(1, t)));
const GRASS = [143, 207, 106];
const GRASS_LIGHT = [166, 219, 120];
const GRASS_DARK = [112, 182, 88];
const RIM = [104, 168, 92];
const SAND = [228, 207, 149];
const BED = [150, 170, 140];

export class TerrainView {
  readonly group = new THREE.Group();
  private readonly water: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly disposables: Array<{ dispose(): void }> = [];
  /** How far from the centre the ground is painted (a town paints all of itself). */
  private readonly paintHalf: number;
  /** The ground's material and the size of its painted map, and which look the map was painted for (the cel
   *  look has its own: flat patches, no scribbles; it is painted again when the look changes). */
  private groundMat: THREE.MeshBasicMaterial | null = null;
  private paintSize = 0;
  private paintedCel = 0;

  constructor(
    readonly field: TerrainField,
    coarse: boolean,
  ) {
    this.paintHalf = field.spec.paintHalf ?? PAINT_HALF_DEFAULT;
    const { mesh, geos, mat } = this.buildMesh(coarse);
    this.group.add(mesh);
    this.disposables.push(...geos, mat);
    // the plateau beyond the grid, out to the fog (always wider than the grid: a ring whose outer edge is inside
    // its inner one turns into a ceiling over a big town)
    const far = new THREE.Mesh(new THREE.RingGeometry(field.size - 12, Math.max(420, field.size + 300), 96, 1).rotateX(-Math.PI / 2), tinted(new THREE.MeshBasicMaterial({ color: new THREE.Color(`rgb(${RIM.join(',')})`).multiplyScalar(0.95) })));
    far.position.y = field.edge - 0.02;
    this.group.add(far);
    this.disposables.push(far.geometry, far.material);
    // water
    const wtex = waterTile();
    wtex.repeat.set((field.size * 2) / 7, (field.size * 2) / 7);
    const wmat = tinted(new THREE.MeshBasicMaterial({ color: '#7cc6ee', map: wtex, transparent: true, opacity: 0.8, depthWrite: false }));
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(field.size * 2, field.size * 2).rotateX(-Math.PI / 2), wmat);
    this.water.position.y = field.waterLevel;
    this.water.renderOrder = 2;
    this.water.name = 'water';
    this.group.add(this.water);
    this.disposables.push(this.water.geometry, wmat, wtex);
  }

  private buildMesh(coarse: boolean): { mesh: THREE.Object3D; geos: THREE.BufferGeometry[]; mat: THREE.Material } {
    const f = this.field;
    const n = f.n;
    const pos = new Float32Array(n * n * 3);
    const uv = new Float32Array(n * n * 2);
    const col = new Float32Array(n * n * 3);
    const nrm = new THREE.Vector3();
    for (let j = 0; j < n; j++) {
      for (let i = 0; i < n; i++) {
        const k = j * n + i;
        const x = -f.size + i * f.step;
        const z = -f.size + j * f.step;
        pos[k * 3] = x;
        pos[k * 3 + 1] = f.heights[k];
        pos[k * 3 + 2] = z;
        uv[k * 2] = (x + this.paintHalf) / (2 * this.paintHalf);
        uv[k * 2 + 1] = (z + this.paintHalf) / (2 * this.paintHalf);
        const [nx, ny, nz] = f.normal(x, z);
        nrm.set(nx, ny, nz);
        const lit = nrm.dot(LIGHT_DIR);
        const shade = Math.max(0.62, Math.min(1.08, 0.6 + 0.45 * lit));
        col[k * 3] = col[k * 3 + 1] = col[k * 3 + 2] = shade;
      }
    }
    // tiles of the grid sharing one set of vertices, each with its own bounds: the camera only draws the tiles in
    // view (a big town's ground is hundreds of thousands of triangles, most of them behind you)
    const position = new THREE.BufferAttribute(pos, 3);
    const uvAttr = new THREE.BufferAttribute(uv, 2);
    const color = new THREE.BufferAttribute(col, 3);
    const tiles = Math.max(1, Math.min(8, Math.round((n - 1) / 40)));
    const per = Math.ceil((n - 1) / tiles);
    const geos: THREE.BufferGeometry[] = [];
    const lo = new THREE.Vector3(), hi = new THREE.Vector3(), v = new THREE.Vector3();
    for (let tj = 0; tj < tiles; tj++)
      for (let ti = 0; ti < tiles; ti++) {
        const i0 = ti * per, i1 = Math.min(n - 1, i0 + per), j0 = tj * per, j1 = Math.min(n - 1, j0 + per);
        if (i1 <= i0 || j1 <= j0) continue;
        const idx = new Uint32Array((i1 - i0) * (j1 - j0) * 6);
        let p = 0;
        lo.set(Infinity, Infinity, Infinity);
        hi.set(-Infinity, -Infinity, -Infinity);
        for (let j = j0; j < j1; j++) {
          for (let i = i0; i < i1; i++) {
            const a = j * n + i;
            const b = a + 1;
            const c = a + n;
            const d = c + 1;
            // same split as TerrainField.height: (a, b, c) and (b, d, c), wound to face up
            idx[p++] = a;
            idx[p++] = c;
            idx[p++] = b;
            idx[p++] = b;
            idx[p++] = c;
            idx[p++] = d;
          }
        }
        for (let j = j0; j <= j1; j++)
          for (let i = i0; i <= i1; i++) {
            const k = (j * n + i) * 3;
            v.set(pos[k], pos[k + 1], pos[k + 2]);
            lo.min(v);
            hi.max(v);
          }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', position);
        geo.setAttribute('uv', uvAttr);
        geo.setAttribute('color', color);
        geo.setIndex(new THREE.BufferAttribute(idx, 1));
        geo.boundingBox = new THREE.Box3(lo.clone(), hi.clone());
        geo.boundingSphere = geo.boundingBox.getBoundingSphere(new THREE.Sphere());
        geos.push(geo);
      }

    // a big town needs more pixels to keep its streets and markings crisp
    const big = this.paintHalf > 120;
    this.paintSize = coarse ? (big ? 2048 : 1024) : big ? 4096 : 2048;
    this.paintedCel = TERRAIN_CEL.value;
    const paint = this.paint(this.paintSize, this.paintedCel > 0.5);
    const detail = detailTile();
    this.disposables.push(detail);
    const mat = new THREE.MeshBasicMaterial({ map: paint, vertexColors: true });
    this.groundMat = mat;
    const water = f.waterLevel;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uDetail = { value: detail };
      shader.uniforms.uWater = { value: water };
      shader.uniforms.uRim = { value: new THREE.Color(`rgb(${RIM.join(',')})`) };
      shader.uniforms.uCel = TERRAIN_CEL;
      shader.vertexShader = 'varying vec3 vWPos;\n' + shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvWPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader =
        'varying vec3 vWPos;\nuniform sampler2D uDetail;\nuniform float uWater;\nuniform vec3 uRim;\nuniform float uCel;\n' +
        shader.fragmentShader.replace(
          '#include <color_fragment>',
          `float tShade = vColor.r;
          diffuseColor.rgb *= mix(tShade, ${CEL_GROUND_FLAT.toFixed(3)} + (tShade - ${CEL_GROUND_FLAT.toFixed(3)}) * ${CEL_GROUND_KEEP.toFixed(3)}, uCel);`,
        ).replace(
          '#include <map_fragment>',
          // cel: where the map is magnified (a big town's map has a third of a metre per texel, and plain
          // filtering smears every edge across it) each pixel takes one of the two most different colours of the
          // texels round it, whichever its filtered colour is nearer: edges come out clean and smooth, where the
          // painted edge was (anti-aliased texels place it within the texel), a pixel wide. Minified, the plain
          // filtered map (no shimmer). No crayon grain.
          // (the screen-space slopes are taken out here, where every pixel runs the same code: inside the branches
          // below derivatives are undefined, so the blend's slope is worked out from them by hand)
          `vec4 tc = texture2D(map, vMapUv);
          vec2 tSize = vec2(textureSize(map, 0));
          vec2 tp = vMapUv * tSize - 0.5;
          vec2 tdx = dFdx(tp), tdy = dFdy(tp);
          if (uCel > 0.5) {
            vec2 fw = abs(tdx) + abs(tdy);
            float px = max(fw.x, fw.y);
            if (px < 1.0) {
              vec2 fl = floor(tp);
              vec2 f = tp - fl;
              ivec2 b = ivec2(fl);
              ivec2 top = ivec2(tSize) - 1;
              // the four texels the filter blends, then a texel out from them on every side (a window centred on
              // the nearest texel left out the far side of an anti-aliased edge texel half the time, and the edge
              // grew a broken hairline of the blended colour)
              vec3 t12[12];
              const ivec2 O[12] = ivec2[12](ivec2(0, 0), ivec2(1, 0), ivec2(0, 1), ivec2(1, 1), ivec2(-1, 0), ivec2(-1, 1),
                ivec2(2, 0), ivec2(2, 1), ivec2(0, -1), ivec2(1, -1), ivec2(0, 2), ivec2(1, 2));
              for (int k = 0; k < 12; k++) t12[k] = texelFetch(map, clamp(b + O[k], ivec2(0), top), 0).rgb;
              vec3 c = mix(mix(t12[0], t12[1], f.x), mix(t12[2], t12[3], f.x), f.y);
              // how c changes across the texel (along x and y of the map)
              vec3 cx = mix(t12[1] - t12[0], t12[3] - t12[2], f.y);
              vec3 cy = mix(t12[2], t12[3], f.x) - mix(t12[0], t12[1], f.x);
              vec3 ca = c;
              float m = -1.0;
              for (int k = 0; k < 12; k++) {
                vec3 d = t12[k] - c;
                float q = dot(d, d);
                if (q > m) { m = q; ca = t12[k]; }
              }
              vec3 cb = ca;
              m = -1.0;
              for (int k = 0; k < 12; k++) {
                vec3 d = t12[k] - ca;
                float q = dot(d, d);
                if (q > m) { m = q; cb = t12[k]; }
              }
              vec3 ab = cb - ca;
              float dd = dot(ab, ab);
              if (dd > 1e-5) {
                float t = clamp(dot(c - ca, ab) / dd, 0.0, 1.0);
                // about a screen pixel of blend (by t's own slope), never more than the texel-based width
                float tw = (abs(dot(cx * tdx.x + cy * tdx.y, ab)) + abs(dot(cx * tdy.x + cy * tdy.y, ab))) / dd;
                float w = clamp(min(tw * 0.75, px * 0.8), 0.002, 0.5);
                tc.rgb = mix(mix(ca, cb, smoothstep(0.5 - w, 0.5 + w, t)), tc.rgb, smoothstep(0.55, 1.0, px));
              }
            }
          }
          diffuseColor *= tc;
          float outside = smoothstep(${(this.paintHalf - 3).toFixed(1)}, ${this.paintHalf.toFixed(1)}, max(abs(vWPos.x), abs(vWPos.z)));
          diffuseColor.rgb = mix(diffuseColor.rgb, uRim, outside);
          diffuseColor.rgb *= mix(texture2D(uDetail, vWPos.xz / 3.2).rgb, vec3(1.0), uCel);
          float shore = 1.0 - smoothstep(0.02, 0.07, abs(vWPos.y - uWater));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.17, 0.17, 0.17), shore * 0.9);`,
        );
      injectTint(shader);
    };
    mat.customProgramCacheKey = () => 'terrain';
    const mesh = new THREE.Group();
    mesh.name = 'ground';
    for (const geo of geos) mesh.add(new THREE.Mesh(geo, mat));
    return { mesh, geos, mat };
  }

  /** The colour map: ground colours per pixel at low resolution, then roads and paths drawn crisp on top. `cel`:
   *  the ground colours are flat patches with clean edges (two grass tones, sand, the rim), and the scribbles,
   *  tile joints and cobbles are left off. */
  private paint(size: number, cel = false): THREE.CanvasTexture {
    const f = this.field;
    const spec = f.spec;
    const low = 320;
    const half = this.paintHalf;
    // the ground's fields on a coarse grid (grass variation, height above the water, distance from the centre)
    const grassAt = new Float32Array(low * low), aboveAt = new Float32Array(low * low);
    for (let py = 0; py < low; py++) {
      for (let px = 0; px < low; px++) {
        const x = -half + ((px + 0.5) / low) * 2 * half;
        const z = -half + ((py + 0.5) / low) * 2 * half;
        grassAt[py * low + px] = fbm(x / 9, z / 9, spec.seed + 3, 3);
        aboveAt[py * low + px] = f.height(x, z) - f.waterLevel;
      }
    }
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = true;
    if (!cel) {
      const lowCanvas = document.createElement('canvas');
      lowCanvas.width = lowCanvas.height = low;
      const lctx = lowCanvas.getContext('2d')!;
      const img = lctx.createImageData(low, low);
      for (let py = 0; py < low; py++) {
        for (let px = 0; px < low; px++) {
          const x = -half + ((px + 0.5) / low) * 2 * half;
          const z = -half + ((py + 0.5) / low) * 2 * half;
          const above = aboveAt[py * low + px];
          const v = grassAt[py * low + px];
          let c = v > 0 ? mix(GRASS, GRASS_LIGHT, v * 1.6) : mix(GRASS, GRASS_DARK, -v * 1.6);
          const r = Math.hypot(x, z);
          c = mix(c, RIM, (r - spec.rimFrom) / 25);
          if (above < 0.75) c = mix(c, SAND, (0.75 - above) / 0.35);
          if (above < 0) c = mix(SAND, BED, -above / 0.9);
          const o = (py * low + px) * 4;
          img.data[o] = c[0];
          img.data[o + 1] = c[1];
          img.data[o + 2] = c[2];
          img.data[o + 3] = 255;
        }
      }
      lctx.putImageData(img, 0, 0);
      ctx.drawImage(lowCanvas, 0, 0, size, size);
    } else {
      // cel: flat patches with clean edges, each filled as one shape at the map's full size where its field
      // crosses a level (the edge runs smoothly between the grid points): grass, lighter and darker grass, the
      // rim, sand and the bed under the water. One fill per patch colour, so the edges are anti-aliased once,
      // a pixel wide, which the shader sharpens into clean curves.
      const k = size / low;
      ctx.fillStyle = `rgb(${GRASS.join(',')})`;
      ctx.fillRect(0, 0, size, size);
      const patches = (field: Float32Array, level: number, sign: number, color: number[]) => {
        ctx.beginPath();
        for (const ring of contours(field, low, level, sign)) {
          ctx.moveTo((ring[0] + 0.5) * k, (ring[1] + 0.5) * k);
          for (let q = 2; q < ring.length; q += 2) ctx.lineTo((ring[q] + 0.5) * k, (ring[q + 1] + 0.5) * k);
          ctx.closePath();
        }
        ctx.fillStyle = `rgb(${color.map((x) => Math.round(x)).join(',')})`;
        ctx.fill('nonzero');
      };
      // (the grass variation smoothed first: fewer, broader patches, calmer than every little ripple of it)
      const broad = blurGrid(blurGrid(grassAt, low, 2), low, 2);
      patches(broad, 0.12, 1, mix(GRASS, GRASS_LIGHT, 0.5));
      patches(broad, -0.12, -1, mix(GRASS, GRASS_DARK, 0.5));
      ctx.fillStyle = `rgb(${RIM.join(',')})`;
      ctx.beginPath();
      ctx.rect(0, 0, size, size);
      ctx.arc(size / 2, size / 2, ((spec.rimFrom + 12) / (2 * half)) * size, 0, Math.PI * 2, true);
      ctx.fill('nonzero');
      patches(aboveAt, 0.55, -1, SAND);
      patches(aboveAt, -0.45, -1, BED);
    }
    const m = size / (2 * half); // pixels per metre
    // cel: the shader keeps one of the two most different texels round each pixel, so a line under about a texel
    // and a half wide broke up into dots and dashes (a big town's map has a third of a metre per texel): markings
    // are painted at least that wide, and edge lines thinner than that (kerbs, the borders of paths) are left
    // off, the colours either side of them meeting in a clean edge of their own
    const MIN_TEXELS = 1.5;
    const mark = (metres: number) => (cel ? Math.max(metres * m, MIN_TEXELS) : Math.max(1, metres * m));
    const edged = (metres: number) => !cel || metres * m >= MIN_TEXELS;
    const P = (x: number, z: number): [number, number] => [(x + half) * m, (z + half) * m];
    const r = rng(spec.seed + 11);
    const stroke = (pts: Array<readonly number[]>, width: number, color: string) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = width * m;
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      pts.forEach((pt, i) => {
        const [sx, sy] = P(pt[0], pt[1]);
        if (i === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      });
      ctx.stroke();
    };
    const scribble = (pts: Array<readonly number[]>, width: number, color: string, count: number) => {
      if (cel) return;
      ctx.strokeStyle = color;
      ctx.lineCap = 'round';
      for (let i = 0; i + 1 < pts.length; i++) {
        const [ax, az] = pts[i];
        const [bx, bz] = pts[i + 1];
        const len = Math.hypot(bx - ax, bz - az);
        for (let k = 0; k < count * len; k++) {
          const t = r();
          const off = (r() - 0.5) * width * 0.9;
          const dx = (bx - ax) / len;
          const dz = (bz - az) / len;
          const x = ax + (bx - ax) * t - dz * off;
          const z = az + (bz - az) * t + dx * off;
          const [sx, sy] = P(x, z);
          const a = -0.7 + (r() - 0.5) * 0.4;
          const l = (0.3 + r() * 0.5) * m;
          ctx.lineWidth = Math.max(1, m * 0.06);
          ctx.beginPath();
          ctx.moveTo(sx, sy);
          ctx.lineTo(sx + Math.cos(a) * l, sy + Math.sin(a) * l);
          ctx.stroke();
        }
      }
    };
    // painted ground: car parks, fields, pitches, sand, tiles
    for (const sf of spec.surfaces ?? []) {
      const [cx, cy] = P(sf.x, sf.z);
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate((-(sf.rot ?? 0) * Math.PI) / 180);
      const w = sf.hw * 2 * m, d = sf.hd * 2 * m;
      if (sf.edge) {
        const e = cel ? mark(0.3) : 0.3 * m;
        ctx.fillStyle = sf.edge;
        ctx.fillRect(-w / 2 - e, -d / 2 - e, w + 2 * e, d + 2 * e);
      }
      ctx.fillStyle = sf.color;
      if (cel && !sf.marks && !sf.edge) {
        // cel: plain lawns and yards (crisp now, not blurred into the grass) get rounded corners, so they read as
        // gardens rather than hard-cornered wedges
        ctx.beginPath();
        ctx.roundRect(-w / 2, -d / 2, w, d, Math.min(2.5 * m, w / 2, d / 2));
        ctx.fill();
      } else ctx.fillRect(-w / 2, -d / 2, w, d);
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = mark(0.14);
      if (sf.marks === 'bays') {
        // parking bays: a line every 2.6 m across the width, open at the front
        for (let x = -w / 2; x <= w / 2 + 1; x += 2.6 * m) {
          ctx.beginPath();
          ctx.moveTo(x, -d / 2);
          ctx.lineTo(x, d / 2 - 0.8 * m);
          ctx.stroke();
        }
      } else if (sf.marks === 'pitch') {
        ctx.strokeRect(-w / 2 + m, -d / 2 + m, w - 2 * m, d - 2 * m);
        ctx.beginPath();
        ctx.moveTo(-w / 2 + m, 0);
        ctx.lineTo(w / 2 - m, 0);
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(0, 0, Math.min(w, d) * 0.15, 0, Math.PI * 2);
        ctx.stroke();
      } else if (sf.marks === 'runway') {
        ctx.lineWidth = mark(0.5);
        ctx.setLineDash([8 * m, 6 * m]);
        ctx.beginPath();
        if (w > d) {
          ctx.moveTo(-w / 2 + 3 * m, 0);
          ctx.lineTo(w / 2 - 3 * m, 0);
        } else {
          ctx.moveTo(0, -d / 2 + 3 * m);
          ctx.lineTo(0, d / 2 - 3 * m);
        }
        ctx.stroke();
        ctx.setLineDash([]);
      } else if (sf.marks === 'tiles' && !cel) {
        ctx.strokeStyle = 'rgba(0,0,0,0.12)';
        ctx.lineWidth = Math.max(1, 0.05 * m);
        for (let x = -w / 2; x <= w / 2; x += m) {
          ctx.beginPath();
          ctx.moveTo(x, -d / 2);
          ctx.lineTo(x, d / 2);
          ctx.stroke();
        }
        for (let y = -d / 2; y <= d / 2; y += m) {
          ctx.beginPath();
          ctx.moveTo(-w / 2, y);
          ctx.lineTo(w / 2, y);
          ctx.stroke();
        }
      } else if (sf.marks === 'furrows') {
        ctx.strokeStyle = 'rgba(70,45,20,0.35)';
        ctx.lineWidth = mark(0.25);
        for (let x = -w / 2 + 0.6 * m; x < w / 2; x += 1.2 * m) {
          ctx.beginPath();
          ctx.moveTo(x, -d / 2);
          ctx.lineTo(x, d / 2);
          ctx.stroke();
        }
      }
      ctx.restore();
    }
    // streets: kerbs, asphalt, a dashed centre line
    for (const st of spec.streets ?? []) stroke(st.pts, st.width + 3.2, '#c9c2b4');
    if (edged(0.15)) for (const st of spec.streets ?? []) stroke(st.pts, st.width + 0.3, '#8e8a82');
    for (const st of spec.streets ?? []) stroke(st.pts, st.width, '#5d5f63');
    ctx.setLineDash([2.5 * m, 2.5 * m]);
    // (cel: a little wider, so the dashes still read as solid paint a third of a metre per texel)
    for (const st of spec.streets ?? []) if (st.width >= 7) stroke(st.pts, cel ? mark(0.3) / m : 0.18, '#f2d45c');
    ctx.setLineDash([]);
    for (const road of spec.roads) {
      if (road.bare) continue;
      if (edged(0.175)) stroke(road.pts, road.width + 0.35, '#8a6a3a');
      stroke(road.pts, road.width, '#d8b97f');
      scribble(road.pts, road.width, 'rgba(120,90,50,0.22)', 10);
    }
    for (const path of spec.paths) {
      if (edged(0.125)) stroke(path.pts, path.width + 0.25, '#9a7d4c');
      stroke(path.pts, path.width, '#e3cc98');
      scribble(path.pts, path.width, 'rgba(120,90,50,0.18)', 6);
    }
    // plaza: cobbles in a circle
    const plaza = spec.pads.find((p) => p.r !== undefined && !p.bare);
    if (plaza?.r) {
      const [cx, cy] = P(plaza.x, plaza.z);
      ctx.fillStyle = '#7a6a52';
      ctx.beginPath();
      ctx.arc(cx, cy, plaza.r * m + (cel ? mark(0.25) : 0.25 * m), 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#d9caa6';
      ctx.beginPath();
      ctx.arc(cx, cy, plaza.r * m, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(90,75,55,0.45)';
      ctx.lineWidth = Math.max(1, m * 0.06);
      for (let i = 0; i < (cel ? 0 : plaza.r * plaza.r * 3); i++) {
        const a = r() * Math.PI * 2;
        const d = Math.sqrt(r()) * plaza.r * 0.95;
        const [sx, sy] = P(plaza.x + Math.cos(a) * d, plaza.z + Math.sin(a) * d);
        ctx.beginPath();
        ctx.ellipse(sx, sy, 0.28 * m, 0.2 * m, r() * Math.PI, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.flipY = false;
    tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.anisotropy = 8;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.needsUpdate = true;
    return tex;
  }

  update(dt: number): void {
    // the look changed to or from cel: paint the ground's map for it
    if (this.groundMat && TERRAIN_CEL.value !== this.paintedCel) {
      this.paintedCel = TERRAIN_CEL.value;
      this.groundMat.map?.dispose();
      this.groundMat.map = this.paint(this.paintSize, this.paintedCel > 0.5);
    }
    const map = this.water.material.map;
    if (map) {
      map.offset.x = (map.offset.x + dt * 0.012) % 1;
      map.offset.y = (map.offset.y + dt * 0.006) % 1;
    }
  }

  dispose(): void {
    this.groundMat?.map?.dispose();
    for (const d of this.disposables) d.dispose();
  }
}

/** A field on an n x n grid averaged over a (2r + 1)-wide square round each sample (the border repeated). */
function blurGrid(f: Float32Array, n: number, r: number): Float32Array {
  const tmp = new Float32Array(n * n), out = new Float32Array(n * n);
  const w = 2 * r + 1;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let d = -r; d <= r; d++) s += f[j * n + Math.max(0, Math.min(n - 1, i + d))];
      tmp[j * n + i] = s / w;
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      let s = 0;
      for (let d = -r; d <= r; d++) s += tmp[Math.max(0, Math.min(n - 1, j + d)) * n + i];
      out[j * n + i] = s / w;
    }
  return out;
}

/**
 * The outlines of where a field sampled on an n x n grid is above `level` (below it, with `sign` -1), as closed
 * rings of grid coordinates, going clockwise round what is inside (counter-clockwise round holes), so filling
 * them all at once with the nonzero rule fills the inside. Each edge crosses a grid side where the field crosses
 * the level, found by interpolating along the side (marching squares); outside the grid the field carries on as
 * at its border, and the rings close a little beyond it.
 */
export function contours(field: ArrayLike<number>, n: number, level: number, sign = 1): number[][] {
  // the grid padded by two samples each side: the border sample repeated, then outside
  const W = n + 4;
  const pad = new Float32Array(W * W).fill(-1);
  for (let j = -1; j <= n; j++)
    for (let i = -1; i <= n; i++) pad[(j + 2) * W + i + 2] = (field[Math.max(0, Math.min(n - 1, j)) * n + Math.max(0, Math.min(n - 1, i))] - level) * sign;
  // a crossing point on each grid side the edge crosses, by side id: 2 * (padded sample) for the side along x
  // from it, + 1 for the side along y
  const point = new Map<number, [number, number]>();
  const next = new Map<number, number>();
  const cross = (i0: number, j0: number, i1: number, j1: number, v0: number, v1: number): number => {
    const id = 2 * ((Math.min(j0, j1) + 2) * W + Math.min(i0, i1) + 2) + (i0 === i1 ? 1 : 0);
    if (!point.has(id)) {
      const t = v0 / (v0 - v1);
      point.set(id, [i0 + (i1 - i0) * t, j0 + (j1 - j0) * t]);
    }
    return id;
  };
  const ci = [0, 1, 1, 0], cj = [0, 0, 1, 1];
  const v = [0, 0, 0, 0];
  const marks: number[] = [], leaves: boolean[] = [];
  for (let j = -2; j <= n; j++)
    for (let i = -2; i <= n; i++) {
      const o = (j + 2) * W + i + 2;
      v[0] = pad[o], v[1] = pad[o + 1], v[2] = pad[o + W + 1], v[3] = pad[o + W];
      const inside = (v[0] > 0 ? 1 : 0) + (v[1] > 0 ? 1 : 0) + (v[2] > 0 ? 1 : 0) + (v[3] > 0 ? 1 : 0);
      if (inside === 0 || inside === 4) continue;
      // walking the corners clockwise, the edge runs from each side where it leaves the inside to the next side
      // where it comes back in
      marks.length = leaves.length = 0;
      for (let q = 0; q < 4; q++) {
        const r = (q + 1) % 4;
        if (v[q] > 0 !== v[r] > 0) {
          marks.push(cross(i + ci[q], j + cj[q], i + ci[r], j + cj[r], v[q], v[r]));
          leaves.push(v[q] > 0);
        }
      }
      for (let q = 0; q < marks.length; q++) if (leaves[q]) next.set(marks[q], marks[(q + 1) % marks.length]);
    }
  const rings: number[][] = [];
  const done = new Set<number>();
  for (const start of next.keys()) {
    if (done.has(start)) continue;
    const ring: number[] = [];
    for (let id: number | undefined = start; id !== undefined && !done.has(id); id = next.get(id)) {
      done.add(id);
      const p = point.get(id)!;
      ring.push(p[0], p[1]);
    }
    if (ring.length >= 6) rings.push(ring);
  }
  return rings;
}

/** Light crayon scribble on white, multiplied over the painted map so grass looks drawn up close. */
function detailTile(): THREE.CanvasTexture {
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, s, s);
  const r = rng(5);
  ctx.lineCap = 'round';
  for (let i = 0; i < 220; i++) {
    const x = r() * s;
    const y = r() * s;
    const a = -0.9 + (r() - 0.5) * 0.5;
    const l = 8 + r() * 22;
    ctx.strokeStyle = `rgba(40,70,30,${(0.05 + r() * 0.08).toFixed(3)})`;
    ctx.lineWidth = 2 + r() * 3;
    for (const ox of [-s, 0, s])
      for (const oy of [-s, 0, s]) {
        ctx.beginPath();
        ctx.moveTo(x + ox, y + oy);
        ctx.lineTo(x + ox + Math.cos(a) * l, y + oy + Math.sin(a) * l);
        ctx.stroke();
      }
  }
  // grass ticks
  for (let i = 0; i < 90; i++) {
    const x = r() * s;
    const y = r() * s;
    ctx.strokeStyle = `rgba(30,60,25,${(0.12 + r() * 0.1).toFixed(3)})`;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (r() - 0.5) * 3, y - 5 - r() * 5);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Wavy crayon lines on white for the water sheet (tinted blue by the material). */
function waterTile(): THREE.CanvasTexture {
  const s = 256;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = s;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, s, s);
  const r = rng(9);
  for (let i = 0; i < 160; i++) {
    const x = r() * s;
    const y = r() * s;
    ctx.strokeStyle = `rgba(20,60,120,${(0.06 + r() * 0.08).toFixed(3)})`;
    ctx.lineWidth = 3 + r() * 4;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + 30 + r() * 30, y + (r() - 0.5) * 6);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 3;
  for (let i = 0; i < 14; i++) {
    const x = r() * s;
    const y = r() * s;
    const w = 14 + r() * 16;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + w / 4, y - 5, x + w / 2, y);
    ctx.quadraticCurveTo(x + (3 * w) / 4, y + 5, x + w, y);
    ctx.stroke();
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

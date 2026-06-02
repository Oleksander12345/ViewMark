/**
 * WGSL shaders for the v1 WebGPU viewer.
 *
 * Pipeline shape (intentionally single-pipeline so we don't have to swap
 * pipelines mid-frame):
 *
 *   Vertex layout:
 *     buffer 0: position (vec3<f32>, stride 12)
 *     buffer 1: uv       (vec2<f32>, stride 8)
 *     buffer 2: instance world matrix (4 × vec4<f32>, stride 64, stepMode
 *               'instance') — column-major 4×4. Ordinary (non-instanced)
 *               chunks bind a single identity matrix and draw instanceCount=1,
 *               so the shader is uniform across both paths. Instanced chunks
 *               carry LOCAL positions that this matrix lifts to world space.
 *
 *   Bind groups:
 *     group(0) binding(0) — Camera uniform
 *     group(1) binding(0) — Material uniform (baseColor + hasTexture flag)
 *     group(1) binding(1) — texture_2d<f32> (baseColorTexture or 1×1 white)
 *     group(1) binding(2) — sampler
 *
 * UV handling for untextured / no-UV chunks:
 *   - Chunks without UVs bind a single (0,0) UV at arrayStride=0, so the
 *     vertex shader still gets a valid UV but every vertex reads zeros.
 *   - Materials without a base-colour texture set `hasTexture = 0` and
 *     point at a 1×1 white dummy texture so the bind group layout stays
 *     uniform across the scene.
 *
 * Normal handling:
 *   - We don't include NORMAL in the vertex format (yet). The fragment
 *     shader derives a per-triangle normal from screen-space derivatives
 *     of the world position. Flat shading is acceptable for v1 and keeps
 *     the vertex buffer narrow.
 */

export const VIEWER_SHADER_WGSL = /* wgsl */ `
struct Camera {
  viewProjection: mat4x4<f32>,
  eye: vec3<f32>,
  _pad0: f32,
};

@group(0) @binding(0) var<uniform> camera: Camera;

struct Material {
  baseColor: vec4<f32>,
  hasTexture: u32,
  _pad0: u32,
  _pad1: u32,
  _pad2: u32,
};

@group(1) @binding(0) var<uniform> material: Material;
@group(1) @binding(1) var baseColorTex: texture_2d<f32>;
@group(1) @binding(2) var baseColorSamp: sampler;

struct VsIn {
  @location(0) position: vec3<f32>,
  @location(1) uv: vec2<f32>,
  // Per-instance world matrix, column-major (one vec4 per column).
  @location(2) m0: vec4<f32>,
  @location(3) m1: vec4<f32>,
  @location(4) m2: vec4<f32>,
  @location(5) m3: vec4<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
  @location(1) uv: vec2<f32>,
};

@vertex
fn vs(in: VsIn) -> VsOut {
  var out: VsOut;
  let instanceMat = mat4x4<f32>(in.m0, in.m1, in.m2, in.m3);
  let worldPos = instanceMat * vec4<f32>(in.position, 1.0);
  out.clipPos = camera.viewProjection * worldPos;
  out.worldPos = worldPos.xyz;
  out.uv = in.uv;
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  // Flat per-triangle normal from screen-space derivatives — works
  // regardless of whether the chunk carried NORMAL.
  let dx = dpdx(in.worldPos);
  let dy = dpdy(in.worldPos);
  let n = normalize(cross(dy, dx));

  let lightDir = normalize(vec3<f32>(0.4, 1.0, 0.6));
  let ndotl = max(dot(n, lightDir), 0.0);
  let ambient = 0.35;
  let lit = clamp(ambient + 0.65 * ndotl, 0.0, 1.0);

  let factor = material.baseColor;
  // Sample the texture unconditionally so the bind-group layout stays
  // single-pipeline; we mix it in only when material.hasTexture is set.
  let texCol = textureSample(baseColorTex, baseColorSamp, in.uv);
  let albedo = select(factor, texCol * factor, material.hasTexture != 0u);

  return vec4<f32>(albedo.rgb * lit, albedo.a);
}
`;

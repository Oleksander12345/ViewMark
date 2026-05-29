/**
 * WGSL shaders for the v1 WebGPU viewer.
 *
 * Design choices:
 *   - One pipeline, one vertex format (position-only). Normals are
 *     derived from screen-space derivatives in the fragment shader so
 *     chunks without NORMAL still render correctly.
 *   - One directional light + ambient. Materials carry a base-colour
 *     factor (RGBA); textures are deferred to v2.
 *   - WebGPU clip-space depth is [0, 1]; the perspective matrix is
 *     built accordingly in `math.ts`.
 *
 * Bind groups:
 *   group(0) binding(0) — Camera uniform   (viewProjection, eye, ...)
 *   group(1) binding(0) — Material uniform (baseColor, ...)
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
};

@group(1) @binding(0) var<uniform> material: Material;

struct VsIn {
  @location(0) position: vec3<f32>,
};

struct VsOut {
  @builtin(position) clipPos: vec4<f32>,
  @location(0) worldPos: vec3<f32>,
};

@vertex
fn vs(in: VsIn) -> VsOut {
  var out: VsOut;
  out.clipPos = camera.viewProjection * vec4<f32>(in.position, 1.0);
  out.worldPos = in.position;
  return out;
}

@fragment
fn fs(in: VsOut) -> @location(0) vec4<f32> {
  // Derive a per-triangle normal from screen-space derivatives. This
  // gives flat shading regardless of whether the source GLB had normals,
  // which keeps the v1 chunk format position-only.
  let dx = dpdx(in.worldPos);
  let dy = dpdy(in.worldPos);
  let n = normalize(cross(dy, dx));

  let lightDir = normalize(vec3<f32>(0.4, 1.0, 0.6));
  let ndotl = max(dot(n, lightDir), 0.0);
  let ambient = 0.35;
  let lit = clamp(ambient + 0.65 * ndotl, 0.0, 1.0);

  let rgb = material.baseColor.rgb * lit;
  return vec4<f32>(rgb, material.baseColor.a);
}
`;

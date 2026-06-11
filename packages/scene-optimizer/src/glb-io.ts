import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
import draco3d from 'draco3dgltf';
import { MeshoptDecoder } from 'meshoptimizer';

/**
 * Build a {@link NodeIO} configured to **read** every GLB our pipeline ingests.
 *
 * - `ALL_EXTENSIONS` so files tagged with KHR/EXT extensions (e.g.
 *   `KHR_texture_transform`, `KHR_materials_*`) parse instead of throwing
 *   "Missing required extension".
 * - The **meshopt decoder** wired under the `meshopt.decoder` dependency key so
 *   GLBs whose geometry is `EXT_meshopt_compression`-compressed (gltfpack /
 *   gltf-transform output, common from many exporters) decode on read. Without
 *   it `readBinary` throws and the asset never produces a scene package.
 * - The **Draco decoder** under `draco3d.decoder` so
 *   `KHR_draco_mesh_compression` geometry (Blender's default "compression"
 *   checkbox, Sketchfab downloads, …) decodes on read too.
 *
 * Note: only **ingest** needs these decoders. We rebake all geometry into our
 * own `VMCHUNK` format, so the browser viewer never has to decode meshopt/draco.
 *
 * Both decoders are WASM modules; they're instantiated once per process and
 * cached so repeated reads don't re-pay the setup.
 */
let _dracoDecoder: Promise<unknown> | undefined;

/** Lazily-instantiated, process-cached Draco decoder module. */
export function dracoDecoderModule(): Promise<unknown> {
  if (!_dracoDecoder) _dracoDecoder = draco3d.createDecoderModule();
  return _dracoDecoder;
}

export async function createGlbReadIO(): Promise<NodeIO> {
  const [decoder] = await Promise.all([dracoDecoderModule(), MeshoptDecoder.ready]);
  return new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder, 'draco3d.decoder': decoder });
}

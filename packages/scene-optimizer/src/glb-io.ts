import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS } from '@gltf-transform/extensions';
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
 *
 * Note: only **ingest** needs these decoders. We rebake all geometry into our
 * own `VMCHUNK` format, so the browser viewer never has to decode meshopt/draco.
 *
 * Draco (`KHR_draco_mesh_compression`) needs the `draco3dgltf` module, which is
 * not yet a dependency — wiring `draco3d.decoder` here is the follow-up.
 *
 * `MeshoptDecoder.ready` resolves the WASM module before the first read so the
 * synchronous decode path inside the extension has the decoder available.
 */
export async function createGlbReadIO(): Promise<NodeIO> {
  await MeshoptDecoder.ready;
  return new NodeIO()
    .registerExtensions(ALL_EXTENSIONS)
    .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
}

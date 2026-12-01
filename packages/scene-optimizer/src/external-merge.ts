import { gzipSync } from 'node:zlib';

import {
  CURRENT_MANIFEST_VERSION,
  OBJECTS_SIDECAR_FILENAME,
  encodeObjectsTable,
  unionBounds,
  type ChunkRef,
  type Material as VmMaterial,
  type SceneManifest,
  type SceneObject,
} from '@viewmark/scene';

import { materialKey, textureKey } from './merge-packages';
import type { ExtractedTexture, OptimizeResult, OptimizerWarning } from './optimize';
import type { ScenePackageStorage, UploadScenePackageResult } from './persist';

/**
 * External Merge — the bounded-memory equivalent of
 * `mergeScenePackages(parts) + uploadScenePackage(...)`.
 *
 * Where the in-RAM merge accumulates EVERY part's chunk/texture bytes plus a
 * second merged copy before uploading, this merger consumes parts one at a
 * time: each chunk/texture is renumbered and written to object storage
 * IMMEDIATELY, and only bounded metadata (id-remap counters, content-hash dedup
 * tables, chunk refs, material list, object table) is retained. Peak RAM is
 * therefore O(one part + metadata) instead of O(whole scene).
 *
 * The renumber/dedup order is byte-for-byte identical to `mergeScenePackages`
 * (parts in order → chunks in manifest order → textures in Map order →
 * materials in order), so the produced package — ids, uris, manifest shape,
 * gzip layout, objects sidecar — is semantically identical. The
 * `external-merge.test.ts` equivalence test locks this against drift.
 */
export type ExternalMergeOptions = {
  generatedAt?: Date;
  generator?: string;
  units?: SceneManifest['units'];
};

export class ExternalPackageMerger {
  private readonly base: string;

  private readonly textureByContent = new Map<string, string>();
  private readonly materialByContent = new Map<string, string>();
  private readonly materials: VmMaterial[] = [];
  private readonly chunkRefs: ChunkRef[] = [];
  private readonly objects: SceneObject[] = [];
  private readonly warnings: OptimizerWarning[] = [];
  private readonly textureKeys: Record<string, string> = {};

  private nextTexIdx = 0;
  private nextMatIdx = 0;
  private nextChunkIdx = 0;
  private nextObjectIdx = 0;
  private readonly stats = { meshCount: 0, vertexCount: 0, triangleCount: 0 };
  private bytesWritten = 0;

  constructor(
    private readonly storage: ScenePackageStorage,
    basePath: string,
  ) {
    this.base = trimSlashes(basePath);
  }

  /**
   * Fold one optimized part into the running package. Writes this part's
   * unique chunks/textures to storage, then releases their byte buffers so the
   * next part starts from a clean RAM baseline.
   */
  async addPart(part: OptimizeResult): Promise<void> {
    // 1. Textures — dedup by content bytes; write each unique one immediately.
    const texUriRemap = new Map<string, string>();
    for (const [oldId, tex] of part.textures) {
      const key = textureKey(tex);
      let globalId = this.textureByContent.get(key);
      if (!globalId) {
        globalId = `tex_${String(this.nextTexIdx++).padStart(5, '0')}`;
        this.textureByContent.set(key, globalId);
        await this.writeTexture(globalId, tex);
      }
      texUriRemap.set(`textures/${oldId}.${tex.ext}`, `textures/${globalId}.${tex.ext}`);
    }
    // Drop this part's texture byte buffers now that uniques are persisted.
    part.textures.clear();

    // 2. Materials — remap their texture uri, then dedup by content.
    const matIdRemap = new Map<string, string>();
    for (const m of part.manifest.materials) {
      const remapped: VmMaterial = {
        ...m,
        ...(m.baseColorTextureUri
          ? { baseColorTextureUri: texUriRemap.get(m.baseColorTextureUri) ?? m.baseColorTextureUri }
          : {}),
      };
      const key = materialKey(remapped);
      let globalId = this.materialByContent.get(key);
      if (!globalId) {
        globalId = m.id === 'mat_default' ? 'mat_default' : `mat_${this.nextMatIdx++}`;
        this.materialByContent.set(key, globalId);
        this.materials.push({ ...remapped, id: globalId });
      }
      matIdRemap.set(m.id, globalId);
    }

    // 3. Chunks — renumber globally, WRITE bytes immediately, keep only the ref.
    const chunkIdRemap = new Map<string, string>();
    for (const ref of part.manifest.chunks) {
      const globalId = `chunk_${String(this.nextChunkIdx++).padStart(5, '0')}`;
      chunkIdRemap.set(ref.id, globalId);
      const bytes = part.chunks.get(ref.id);
      if (bytes) {
        await this.writeChunk(globalId, bytes);
        part.chunks.delete(ref.id); // release as soon as it's persisted
      }
      this.chunkRefs.push({
        ...ref,
        id: globalId,
        uri: `chunks/${globalId}.bin`,
        ...(ref.materialId ? { materialId: matIdRemap.get(ref.materialId) ?? ref.materialId } : {}),
      });
    }

    // 4. Objects — renumber globally, remap chunk id.
    for (const o of part.objects) {
      this.objects.push({
        ...o,
        id: `obj_${String(this.nextObjectIdx++).padStart(5, '0')}`,
        chunkId: chunkIdRemap.get(o.chunkId) ?? o.chunkId,
      });
    }

    // 5. Stats + warnings.
    this.stats.meshCount += part.manifest.stats.meshCount;
    this.stats.vertexCount += part.manifest.stats.vertexCount;
    this.stats.triangleCount += part.manifest.stats.triangleCount;
    for (const w of part.warnings) this.warnings.push(w);
  }

  /**
   * Write the objects sidecar then the manifest (manifest LAST so the viewer
   * never sees a package pointing at not-yet-readable files). Returns the same
   * shape as `uploadScenePackage` so `buildViewerAssetMetadata` is reused.
   */
  async finalize(
    options: ExternalMergeOptions = {},
  ): Promise<{ manifest: SceneManifest; upload: UploadScenePackageResult }> {
    const bounds =
      this.chunkRefs.length > 0
        ? unionBounds(this.chunkRefs.map((c) => c.bounds))
        : unionBounds([]);

    const manifest: SceneManifest = {
      version: CURRENT_MANIFEST_VERSION,
      generator: options.generator ?? '@viewmark/scene-optimizer@0.1.0',
      generatedAt: (options.generatedAt ?? new Date()).toISOString(),
      units: options.units ?? 'unknown',
      bounds,
      stats: {
        objectCount: this.objects.length,
        meshCount: this.stats.meshCount,
        materialCount: this.materials.length,
        textureCount: this.textureByContent.size,
        vertexCount: this.stats.vertexCount,
        triangleCount: this.stats.triangleCount,
      },
      warnings: this.warnings,
      materials: this.materials,
      chunks: this.chunkRefs,
      objectsUri: OBJECTS_SIDECAR_FILENAME,
      objects: [],
    };

    const objectsKey = `${this.base}/${OBJECTS_SIDECAR_FILENAME}`;
    const encoded = encodeObjectsTable(this.objects);
    const objectsBody = gzipSync(
      Buffer.from(encoded.buffer, encoded.byteOffset, encoded.byteLength),
      { level: 9 },
    );
    await this.storage.put({
      key: objectsKey,
      body: objectsBody,
      contentType: 'application/octet-stream',
      size: objectsBody.byteLength,
    });
    this.bytesWritten += objectsBody.byteLength;

    const manifestKey = `${this.base}/manifest.json`;
    const manifestBody = Buffer.from(JSON.stringify(manifest), 'utf8');
    await this.storage.put({
      key: manifestKey,
      body: manifestBody,
      contentType: 'application/json',
      size: manifestBody.byteLength,
    });
    this.bytesWritten += manifestBody.byteLength;

    const upload: UploadScenePackageResult = {
      manifestKey,
      objectsKey,
      chunkKeys: {}, // not retained (bounded-memory); not read by buildViewerAssetMetadata
      textureKeys: this.textureKeys,
      bytesWritten: this.bytesWritten,
    };
    return { manifest, upload };
  }

  private async writeChunk(id: string, bytes: Uint8Array): Promise<void> {
    const raw = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const buf = gzipSync(raw, { level: 9 });
    await this.storage.put({
      key: `${this.base}/chunks/${id}.bin`,
      body: buf,
      contentType: 'application/octet-stream',
      size: buf.byteLength,
    });
    this.bytesWritten += buf.byteLength;
  }

  private async writeTexture(id: string, tex: ExtractedTexture): Promise<void> {
    const key = `${this.base}/textures/${id}.${tex.ext}`;
    const buf = Buffer.from(tex.bytes.buffer, tex.bytes.byteOffset, tex.bytes.byteLength);
    await this.storage.put({ key, body: buf, contentType: tex.mimeType, size: buf.byteLength });
    this.textureKeys[id] = key;
    this.bytesWritten += buf.byteLength;
  }
}

function trimSlashes(s: string): string {
  return s.replace(/^\/+|\/+$/g, '');
}

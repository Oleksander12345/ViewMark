import { MODEL_PROCESSING_HEAVY_QUEUE, QUEUE_NAMES } from './enums';

export type SceneSourceFormat = 'glb' | 'gltf' | 'unknown';

export type RiskSignal = {
  code: string;
  severity: 'info' | 'warning' | 'danger';
  message: string;
  confidence: 'high' | 'medium' | 'low';
};

export type SceneMetadataFacts = {
  schemaVersion: number;
  parserVersion?: string;
  source?: {
    storageKey?: string;
    sizeBytes?: number;
    etag?: string;
    hash?: string;
    format?: SceneSourceFormat;
  };
  glb?: {
    validHeader: boolean;
    version?: number;
    totalLength?: number;
    jsonChunkLength?: number;
    binChunkLength?: number;
    chunkCount?: number;
  };
  gltf?: {
    assetVersion?: string;
    extensionsUsed?: string[];
    extensionsRequired?: string[];
    buffersCount?: number;
    bufferViewsCount?: number;
    accessorsCount?: number;
    meshesCount?: number;
    primitivesCount?: number;
    nodesCount?: number;
    materialsCount?: number;
    imagesCount?: number;
    texturesCount?: number;
  };
  geometry?: {
    estimatedVertexCount?: number;
    estimatedIndexCount?: number;
    estimatedDecodedGeometryBytes?: number;
    maxBufferViewByteLength?: number;
    hasSparseAccessors?: boolean;
    hasInterleavedBufferViews?: boolean;
    hasDracoCompression?: boolean;
    hasMeshoptCompression?: boolean;
    hasQuantization?: boolean;
  };
  textures?: {
    embeddedImageCount?: number;
    externalImageCount?: number;
    estimatedCompressedImageBytes?: number;
    estimatedDecodedTextureBytes?: number;
    decodedTextureEstimateConfidence?: 'high' | 'medium' | 'low' | 'unknown';
  };
  integrity?: {
    validJsonChunk?: boolean;
    declaredLengthMatchesActual?: boolean;
    missingExternalResources?: string[];
    unsupportedRequiredExtensions?: string[];
    errors?: string[];
    warnings?: string[];
  };
  riskSignals?: RiskSignal[];
  estimateConfidence: 'high' | 'medium' | 'low';
};

export type ProcessingDecision =
  | 'ALLOW'
  | 'ALLOW_WITH_DEGRADED_ANALYSIS'
  | 'ROUTE_TO_HEAVY_QUEUE'
  | 'REQUIRE_MANUAL_OR_ASYNC_PROCESSING'
  | 'REJECT';

export type OptimizerPolicy =
  | 'prefer_streaming'
  | 'require_streaming'
  | 'allow_buffered_if_budget'
  // C3: estimated peak RAM exceeds the safe fast-path budget — the optimizer
  // must use the (future) bounded-memory / external-merge path, not buffer the
  // whole package. RAM-triggered, never size-triggered.
  | 'require_external_merge'
  | 'disallow_buffered';

export type AnalyzerDepth =
  | 'full'
  | 'lightweight'
  | 'structural_only'
  | 'skip_expensive_geometry_checks';

/**
 * Human-readable processing path the analyzer selected. Stored on the plan
 * (and persisted to ModelVersion metadata) so a later C1 reconciler can
 * re-enqueue a job onto the SAME lane/strategy instead of the default queue.
 */
export type SelectedProcessingPath =
  | 'fast_in_memory'
  | 'external_merge'
  | 'manual_async'
  | 'rejected';

/**
 * Snapshot of the memory-admission math behind a decision. Pure inputs in,
 * pure numbers out — recorded for diagnostics and later worker-side recheck.
 */
export type MemoryAssessment = {
  totalMemoryMb?: number;
  freeMemoryMb?: number;
  configuredMemoryBudgetMb?: number;
  systemReservedFloorMb: number;
  fastPathSafetyRatio: number;
  effectiveFastPathBudgetMb?: number;
  estimatedPeakMemoryMb: number;
  /** False when neither a configured budget nor a free-RAM snapshot was given. */
  budgetKnown: boolean;
};

export type ProcessingPlan = {
  schemaVersion: number;
  decision: ProcessingDecision;
  optimizerPolicy: OptimizerPolicy;
  analyzerDepth: AnalyzerDepth;
  workerProfile: 'default' | 'heavy' | 'manual_async';
  memoryBudgetMb?: number;
  timeoutBudgetMs?: number;
  concurrencyWeight?: number;
  reasonCodes: string[];
  metadataFactsId?: string;
  // ---- C3 admission diagnostics (all optional; absent on legacy callers) ----
  selectedProcessingPath?: SelectedProcessingPath;
  estimatedPeakMemoryMb?: number;
  effectiveBudgetMb?: number;
  memoryAssessment?: MemoryAssessment;
};

/** Optional inputs that turn buildProcessingPlan into a real RAM-admission gate. */
export type ProcessingPlanOptions = {
  /** Hard cap on the fast-path budget (VIEWMARK_WORKER_MEMORY_BUDGET_MB). */
  memoryBudgetMb?: number;
  timeoutBudgetMs?: number;
  /** Total RAM — the basis for the fast-path budget (minus the floor). */
  totalMemoryMb?: number;
  /** Momentary free RAM — diagnostics only; NOT used for the admission budget
   *  (the runtime watchdog guards live free-RAM pressure instead). */
  freeMemoryMb?: number;
  /** Reserved for OS + API + PG + Redis + MinIO (VIEWMARK_SYSTEM_MEMORY_FLOOR_MB). */
  systemFloorMb?: number;
  /** Fraction of the budget treated as safe for the fast path (0..1). */
  fastPathSafetyRatio?: number;
  /** Official supported scene size; above it → manual/async (not external merge). */
  maxSupportedSceneSizeMb?: number;
};

export type OptimizerFallbackEvent = {
  event: 'optimizer.buffered_fallback';
  severity: 'warning' | 'error';
  modelVersionId?: string;
  jobId?: string;
  attempt?: number;
  plannedOptimizerMode?: 'streaming' | 'buffered' | 'unknown';
  actualOptimizerMode: 'buffered';
  fallbackExpected: boolean;
  fallbackReason: string;
  triggeringFeature?: string;
  fallbackType?:
    | 'planned_buffered_mode'
    | 'unexpected_buffered_fallback'
    | 'blocked_buffered_fallback'
    | 'fallback_caused_degraded_analysis';
  optimizerPolicy?: OptimizerPolicy;
  estimatedBufferedBytes?: number;
  memoryBudgetMb?: number;
  rssBeforeMb?: number;
  rssAfterMb?: number;
  heapUsedMb?: number;
  actionTaken: 'continued_buffered' | 'blocked_by_policy' | 'failed_safe' | 'reroute_required';
  metadataEstimateConfidence?: SceneMetadataFacts['estimateConfidence'];
  metadataRiskSignals?: SceneMetadataFacts['riskSignals'];
};

export type RuntimeProcessingReport = {
  schemaVersion: number;
  metadataFacts?: SceneMetadataFacts;
  processingPlan?: ProcessingPlan;
  optimizer?: {
    plannedMode?: 'streaming' | 'buffered' | 'unknown';
    actualMode?: 'streaming' | 'buffered' | 'unknown';
    fallbackOccurred: boolean;
    fallbackEvents: OptimizerFallbackEvent[];
  };
  analyzer?: {
    plannedDepth?: AnalyzerDepth;
    actualDepth?: AnalyzerDepth;
    skippedChecks?: string[];
  };
  memory?: {
    peakRssMb?: number;
    heapUsedMb?: number;
    bytesBufferedEstimate?: number;
  };
  warnings?: string[];
  errors?: string[];
};

export type ExtractSceneMetadataFactsInput = {
  getRange: (start: number, length: number) => Promise<Uint8Array>;
  source?: SceneMetadataFacts['source'];
  maxJsonChunkBytes?: number;
};

const GLB_MAGIC = 0x46546c67;
const CHUNK_JSON = 0x4e4f534a;
const CHUNK_BIN = 0x004e4942;
const DEFAULT_MAX_JSON_CHUNK_BYTES = 64 * 1024 * 1024;
const SCHEMA_VERSION = 1;
const PARSER_VERSION = 'scene-processing@1';

// ---- C3 memory-admission defaults (all overridable via ProcessingPlanOptions).
const MB_BYTES = 1024 * 1024;
/**
 * Reserved RAM (subtracted from TOTAL, not free) for OS/API/PG/Redis/MinIO on a
 * shared server. A modest default so dev/16GB boxes get a sane fast-path budget;
 * production tunes it up via VIEWMARK_SYSTEM_MEMORY_FLOOR_MB from soak results.
 */
const DEFAULT_SYSTEM_FLOOR_MB = 4 * 1024;
/** Use only this fraction of the budget for the fast path (headroom for spikes). */
const DEFAULT_FAST_PATH_SAFETY_RATIO = 0.8;
/** Official supported scene size — above this, manual/async (not external merge). */
export const DEFAULT_MAX_SUPPORTED_SCENE_SIZE_MB = 5 * 1024;
/** Decoded geometry is re-expanded by gltf-transform Document + transforms. */
const GEOMETRY_WORKING_MULTIPLIER = 3;
/** Buffered worst-case fallback when geometry facts are thin/low-confidence. */
const FILE_SIZE_PEAK_FALLBACK_MULTIPLIER = 6;
/** Inflate the peak estimate when confidence is low (stay conservative). */
const LOW_CONFIDENCE_PEAK_INFLATION = 1.5;

const FAST_QUEUE = QUEUE_NAMES.MODEL_PROCESSING;
const HEAVY_QUEUE = MODEL_PROCESSING_HEAVY_QUEUE;

const SUPPORTED_REQUIRED_EXTENSIONS = new Set([
  'KHR_draco_mesh_compression',
  'EXT_meshopt_compression',
  'KHR_mesh_quantization',
  'KHR_materials_unlit',
]);

const COMPONENT_BYTES: Record<number, number> = {
  5120: 1,
  5121: 1,
  5122: 2,
  5123: 2,
  5125: 4,
  5126: 4,
};

const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
};

export async function extractSceneMetadataFacts(
  input: ExtractSceneMetadataFactsInput,
): Promise<SceneMetadataFacts> {
  const sourceSize = input.source?.sizeBytes;
  const format = input.source?.format ?? 'unknown';
  const base: SceneMetadataFacts = {
    schemaVersion: SCHEMA_VERSION,
    parserVersion: PARSER_VERSION,
    source: input.source,
    integrity: {},
    riskSignals: [],
    estimateConfidence: 'low',
  };

  if (format === 'gltf') {
    return extractGltfFacts(input, base);
  }

  const header = Buffer.from(await input.getRange(0, 12));
  if (header.byteLength < 12 || header.readUInt32LE(0) !== GLB_MAGIC) {
    return withRisk(
      {
        ...base,
        glb: { validHeader: false },
        integrity: {
          ...base.integrity,
          errors: ['GLB header missing or invalid.'],
        },
      },
      'glb.invalid_header',
      'danger',
      'GLB header is missing or has invalid magic.',
      'high',
    );
  }

  const version = header.readUInt32LE(4);
  const declaredLength = header.readUInt32LE(8);
  const declaredLengthMatchesActual =
    typeof sourceSize === 'number' ? declaredLength === sourceSize : undefined;
  let facts: SceneMetadataFacts = {
    ...base,
    glb: {
      validHeader: true,
      version,
      totalLength: declaredLength,
    },
    integrity: {
      ...base.integrity,
      ...(declaredLengthMatchesActual !== undefined ? { declaredLengthMatchesActual } : {}),
    },
    estimateConfidence: 'medium',
  };
  if (declaredLengthMatchesActual === false) {
    facts = withRisk(
      facts,
      'glb.length_mismatch',
      'danger',
      'GLB declared length does not match the actual object size.',
      'high',
    );
  }

  const chunkHeader = Buffer.from(await input.getRange(12, 8));
  if (chunkHeader.byteLength < 8 || chunkHeader.readUInt32LE(4) !== CHUNK_JSON) {
    return withRisk(
      {
        ...facts,
        integrity: {
          ...facts.integrity,
          validJsonChunk: false,
          errors: [...(facts.integrity?.errors ?? []), 'First GLB chunk is not JSON.'],
        },
      },
      'glb.json_chunk_missing',
      'danger',
      'First GLB chunk is not a JSON chunk.',
      'high',
    );
  }

  const jsonChunkLength = chunkHeader.readUInt32LE(0);
  const maxJson = input.maxJsonChunkBytes ?? DEFAULT_MAX_JSON_CHUNK_BYTES;
  facts = {
    ...facts,
    glb: { ...facts.glb!, jsonChunkLength },
  };
  if (jsonChunkLength > maxJson) {
    return withRisk(
      {
        ...facts,
        integrity: {
          ...facts.integrity,
          validJsonChunk: false,
          warnings: [
            ...(facts.integrity?.warnings ?? []),
            `JSON chunk is ${jsonChunkLength} bytes, over metadata cap ${maxJson}.`,
          ],
        },
        estimateConfidence: 'low',
      },
      'glb.json_chunk_too_large',
      'warning',
      'GLB JSON chunk is too large for lightweight metadata extraction.',
      'medium',
    );
  }

  let json: GltfRoot;
  try {
    const jsonBytes = Buffer.from(await input.getRange(20, jsonChunkLength));
    json = JSON.parse(jsonBytes.toString('utf8').trim()) as GltfRoot;
  } catch (err) {
    return withRisk(
      {
        ...facts,
        integrity: {
          ...facts.integrity,
          validJsonChunk: false,
          errors: [
            ...(facts.integrity?.errors ?? []),
            `Could not parse GLB JSON chunk: ${err instanceof Error ? err.message : String(err)}`,
          ],
        },
      },
      'glb.invalid_json_chunk',
      'danger',
      'GLB JSON chunk could not be parsed.',
      'high',
    );
  }

  const chunkInfo = await readGlbChunkSummary(
    input,
    20 + jsonChunkLength,
    sourceSize ?? declaredLength,
  );
  const withChunks: SceneMetadataFacts = {
    ...facts,
    glb: {
      ...facts.glb!,
      binChunkLength: chunkInfo.binChunkLength,
      chunkCount: chunkInfo.chunkCount,
    },
    integrity: {
      ...facts.integrity,
      validJsonChunk: true,
    },
  };
  return summarizeGltfJson(json, withChunks);
}

function extractGltfFacts(
  input: ExtractSceneMetadataFactsInput,
  base: SceneMetadataFacts,
): Promise<SceneMetadataFacts> {
  const size = input.source?.sizeBytes ?? 0;
  const maxJson = input.maxJsonChunkBytes ?? DEFAULT_MAX_JSON_CHUNK_BYTES;
  if (size <= 0 || size > maxJson) {
    return Promise.resolve(
      withRisk(
        {
          ...base,
          estimateConfidence: 'low',
          integrity: {
            ...base.integrity,
            validJsonChunk: false,
            warnings: [`GLTF JSON size is ${size} bytes; metadata pass cap is ${maxJson}.`],
          },
        },
        'gltf.json_too_large_or_unknown',
        'warning',
        'GLTF JSON is too large or has unknown size for lightweight extraction.',
        'medium',
      ),
    );
  }
  return input.getRange(0, size).then((bytes) => {
    try {
      const json = JSON.parse(Buffer.from(bytes).toString('utf8')) as GltfRoot;
      return summarizeGltfJson(json, {
        ...base,
        integrity: { ...base.integrity, validJsonChunk: true },
      });
    } catch (err) {
      return withRisk(
        {
          ...base,
          integrity: {
            ...base.integrity,
            validJsonChunk: false,
            errors: [
              `Could not parse GLTF JSON: ${err instanceof Error ? err.message : String(err)}`,
            ],
          },
        },
        'gltf.invalid_json',
        'danger',
        'GLTF JSON could not be parsed.',
        'high',
      );
    }
  });
}

async function readGlbChunkSummary(
  input: ExtractSceneMetadataFactsInput,
  firstHeaderOffset: number,
  totalLength: number,
): Promise<{ binChunkLength?: number; chunkCount: number }> {
  let offset = firstHeaderOffset;
  let chunkCount = 1;
  let binChunkLength: number | undefined;
  while (offset + 8 <= totalLength) {
    const header = Buffer.from(await input.getRange(offset, 8));
    if (header.byteLength < 8) break;
    const length = header.readUInt32LE(0);
    const type = header.readUInt32LE(4);
    chunkCount += 1;
    if (type === CHUNK_BIN && binChunkLength === undefined) binChunkLength = length;
    offset += 8 + length;
  }
  return { binChunkLength, chunkCount };
}

type GltfRoot = Record<string, unknown>;

function summarizeGltfJson(json: GltfRoot, facts: SceneMetadataFacts): SceneMetadataFacts {
  const accessors = asArray(json.accessors);
  const bufferViews = asArray(json.bufferViews);
  const buffers = asArray(json.buffers);
  const meshes = asArray(json.meshes);
  const nodes = asArray(json.nodes);
  const materials = asArray(json.materials);
  const images = asArray(json.images);
  const textures = asArray(json.textures);
  const extensionsUsed = stringArray(json.extensionsUsed);
  const extensionsRequired = stringArray(json.extensionsRequired);
  const unsupportedRequiredExtensions = extensionsRequired.filter(
    (ext) => !SUPPORTED_REQUIRED_EXTENSIONS.has(ext),
  );

  let primitivesCount = 0;
  let estimatedVertexCount = 0;
  let estimatedIndexCount = 0;
  let hasDracoCompression = extensionsUsed.includes('KHR_draco_mesh_compression');
  let hasSparseAccessors = false;
  let estimatedDecodedGeometryBytes = 0;

  for (const accessor of accessors) {
    if (isRecord(accessor) && isRecord(accessor.sparse)) hasSparseAccessors = true;
    const count = numberValue(isRecord(accessor) ? accessor.count : undefined) ?? 0;
    const componentType = numberValue(isRecord(accessor) ? accessor.componentType : undefined);
    const type = stringValue(isRecord(accessor) ? accessor.type : undefined);
    const bytes = componentType ? COMPONENT_BYTES[componentType] : undefined;
    const components = type ? TYPE_COMPONENTS[type] : undefined;
    if (count > 0 && bytes && components) {
      estimatedDecodedGeometryBytes += count * bytes * components;
    }
  }

  for (const mesh of meshes) {
    if (!isRecord(mesh)) continue;
    for (const primitive of asArray(mesh.primitives)) {
      if (!isRecord(primitive)) continue;
      primitivesCount += 1;
      if (
        isRecord(primitive.extensions) &&
        isRecord(primitive.extensions.KHR_draco_mesh_compression)
      ) {
        hasDracoCompression = true;
      }
      const attributes = isRecord(primitive.attributes) ? primitive.attributes : {};
      const posIndex = numberValue(attributes.POSITION);
      if (posIndex !== undefined) {
        const pos = accessors[posIndex];
        estimatedVertexCount += numberValue(isRecord(pos) ? pos.count : undefined) ?? 0;
      }
      const indexAccessor = numberValue(primitive.indices);
      if (indexAccessor !== undefined) {
        const idx = accessors[indexAccessor];
        estimatedIndexCount += numberValue(isRecord(idx) ? idx.count : undefined) ?? 0;
      }
    }
  }

  const hasMeshoptCompression =
    extensionsUsed.includes('EXT_meshopt_compression') ||
    bufferViews.some(
      (bv) =>
        isRecord(bv) && isRecord(bv.extensions) && isRecord(bv.extensions.EXT_meshopt_compression),
    );
  const hasQuantization = extensionsUsed.includes('KHR_mesh_quantization');
  const hasInterleavedBufferViews = bufferViews.some((bv) => {
    if (!isRecord(bv)) return false;
    const stride = numberValue(bv.byteStride);
    return stride !== undefined && stride > 0;
  });
  let maxBufferViewByteLength = 0;
  for (const bv of bufferViews) {
    const len = numberValue(isRecord(bv) ? bv.byteLength : undefined) ?? 0;
    maxBufferViewByteLength = Math.max(maxBufferViewByteLength, len);
  }

  const embeddedImageCount = images.filter(
    (image) => isRecord(image) && numberValue(image.bufferView) !== undefined,
  ).length;
  const externalImageCount = images.filter(
    (image) => isRecord(image) && typeof image.uri === 'string',
  ).length;
  let estimatedCompressedImageBytes = 0;
  for (const image of images) {
    if (!isRecord(image)) continue;
    const bvIndex = numberValue(image.bufferView);
    if (bvIndex === undefined) continue;
    const bv = bufferViews[bvIndex];
    estimatedCompressedImageBytes += numberValue(isRecord(bv) ? bv.byteLength : undefined) ?? 0;
  }
  const missingExternalResources = [
    ...buffers
      .filter(
        (buffer) =>
          isRecord(buffer) &&
          typeof buffer.uri === 'string' &&
          !String(buffer.uri).startsWith('data:'),
      )
      .map((buffer) => String((buffer as Record<string, unknown>).uri)),
    ...images
      .filter(
        (image) =>
          isRecord(image) &&
          typeof image.uri === 'string' &&
          !String(image.uri).startsWith('data:'),
      )
      .map((image) => String((image as Record<string, unknown>).uri)),
  ];

  let next: SceneMetadataFacts = {
    ...facts,
    gltf: {
      assetVersion: stringValue(isRecord(json.asset) ? json.asset.version : undefined),
      extensionsUsed,
      extensionsRequired,
      buffersCount: buffers.length,
      bufferViewsCount: bufferViews.length,
      accessorsCount: accessors.length,
      meshesCount: meshes.length,
      primitivesCount,
      nodesCount: nodes.length,
      materialsCount: materials.length,
      imagesCount: images.length,
      texturesCount: textures.length,
    },
    geometry: {
      estimatedVertexCount,
      estimatedIndexCount,
      estimatedDecodedGeometryBytes,
      maxBufferViewByteLength,
      hasSparseAccessors,
      hasInterleavedBufferViews,
      hasDracoCompression,
      hasMeshoptCompression,
      hasQuantization,
    },
    textures: {
      embeddedImageCount,
      externalImageCount,
      estimatedCompressedImageBytes,
      decodedTextureEstimateConfidence: images.length > 0 ? 'low' : 'unknown',
    },
    integrity: {
      ...facts.integrity,
      ...(missingExternalResources.length > 0 ? { missingExternalResources } : {}),
      ...(unsupportedRequiredExtensions.length > 0 ? { unsupportedRequiredExtensions } : {}),
    },
    estimateConfidence:
      hasDracoCompression || hasMeshoptCompression || hasQuantization ? 'medium' : 'high',
  };

  if (unsupportedRequiredExtensions.length > 0) {
    next = withRisk(
      next,
      'gltf.unsupported_required_extensions',
      'danger',
      `Unsupported required extensions: ${unsupportedRequiredExtensions.join(', ')}.`,
      'high',
    );
  }
  if (hasSparseAccessors) {
    next = withRisk(
      next,
      'geometry.sparse_accessors',
      'warning',
      'Sparse accessors may require buffered decode or degraded analysis.',
      'high',
    );
  }
  if (hasDracoCompression || hasMeshoptCompression) {
    next = withRisk(
      next,
      'geometry.compressed',
      'warning',
      'Compressed geometry may require a buffered fallback path.',
      'high',
    );
  }
  if (hasInterleavedBufferViews) {
    next = withRisk(
      next,
      'geometry.interleaved_buffer_views',
      'info',
      'Interleaved buffer views detected; streaming support depends on reader coverage.',
      'medium',
    );
  }
  if (missingExternalResources.length > 0) {
    next = withRisk(
      next,
      'gltf.external_resources',
      'warning',
      'GLTF references external resources that must be available beside the scene.',
      'medium',
    );
  }
  return next;
}

/**
 * Decide HOW (and whether) a scene should be processed.
 *
 * Two orthogonal axes:
 *  - geometry correctness (compressed/sparse/etc.) → optimizer/analyzer policy;
 *  - RAM admission (estimated peak vs effective fast-path budget) → fast path
 *    vs external-merge fallback. The RAM axis is **never size-triggered**: a
 *    5 GB scene on a box with plenty of free RAM still takes the fast path.
 *
 * Precedence: integrity REJECT → over-supported-size (manual/async) →
 * RAM-over-budget (external merge) → geometry-correctness routing → fast path.
 */
export function buildProcessingPlan(
  facts: SceneMetadataFacts,
  opts: ProcessingPlanOptions = {},
): ProcessingPlan {
  const reasonCodes = new Set<string>();
  for (const signal of facts.riskSignals ?? []) reasonCodes.add(signal.code);

  // 1) Integrity reject — corrupt/unsupported input is never processable.
  const hardReject =
    facts.glb?.validHeader === false ||
    facts.integrity?.validJsonChunk === false ||
    facts.integrity?.declaredLengthMatchesActual === false ||
    (facts.integrity?.unsupportedRequiredExtensions?.length ?? 0) > 0;
  if (hardReject) {
    return finalizePlan(
      {
        decision: 'REJECT',
        optimizerPolicy: 'disallow_buffered',
        analyzerDepth: 'structural_only',
        workerProfile: 'manual_async',
        selectedProcessingPath: 'rejected',
        concurrencyWeight: 0,
      },
      reasonCodes,
      opts,
      undefined,
    );
  }

  // 2) Memory assessment (pure: estimate vs effective fast-path budget).
  const assessment = assessMemory(facts, opts);
  if (!assessment.budgetKnown) reasonCodes.add('memory_budget_unknown');
  if (facts.estimateConfidence === 'low') reasonCodes.add('memory_estimate_low_confidence');

  // 3) Above official support → manual/async. NOT external merge, NOT reject:
  //    a >5 GB scene is simply outside what we auto-process today.
  const sizeMb =
    facts.source?.sizeBytes !== undefined
      ? Math.ceil(facts.source.sizeBytes / MB_BYTES)
      : undefined;
  const maxSupportedMb = positiveOr(
    opts.maxSupportedSceneSizeMb,
    DEFAULT_MAX_SUPPORTED_SCENE_SIZE_MB,
  );
  if (sizeMb !== undefined && sizeMb > maxSupportedMb) {
    reasonCodes.add('scene.over_supported_size');
    return finalizePlan(
      {
        decision: 'REQUIRE_MANUAL_OR_ASYNC_PROCESSING',
        optimizerPolicy: 'disallow_buffered',
        analyzerDepth: 'structural_only',
        workerProfile: 'manual_async',
        selectedProcessingPath: 'manual_async',
        concurrencyWeight: 0,
      },
      reasonCodes,
      opts,
      assessment,
    );
  }

  // Geometry-correctness signals feed optimizer/analyzer policy, not the
  // fast-vs-external decision.
  const geometry = facts.geometry;
  const compressed = Boolean(geometry?.hasDracoCompression || geometry?.hasMeshoptCompression);
  if (compressed) reasonCodes.add('geometry.compressed');
  if (geometry?.hasSparseAccessors) reasonCodes.add('geometry.sparse_accessors');
  if (geometry?.hasQuantization) reasonCodes.add('geometry.quantized');
  if (geometry?.hasInterleavedBufferViews) reasonCodes.add('geometry.interleaved_buffer_views');
  const streamingIncompatible = Boolean(compressed || geometry?.hasSparseAccessors);
  const nonStreamingRisk = Boolean(
    streamingIncompatible || geometry?.hasQuantization || geometry?.hasInterleavedBufferViews,
  );

  // 4) RAM admission: estimated peak over the safe budget → external merge.
  //    Only fires when we actually know a budget (config or free-RAM snapshot).
  if (
    assessment.budgetKnown &&
    assessment.effectiveFastPathBudgetMb !== undefined &&
    assessment.estimatedPeakMemoryMb > assessment.effectiveFastPathBudgetMb
  ) {
    reasonCodes.add('fast_path_memory_over_budget');
    return finalizePlan(
      {
        decision: 'ROUTE_TO_HEAVY_QUEUE',
        optimizerPolicy: 'require_external_merge',
        analyzerDepth: 'structural_only',
        workerProfile: 'heavy',
        selectedProcessingPath: 'external_merge',
        concurrencyWeight: 2,
      },
      reasonCodes,
      opts,
      assessment,
    );
  }

  // 5) Streaming-incompatible geometry → buffered heavy handling (in-memory,
  //    just not stream-decodable). Preserves prior behavior.
  if (streamingIncompatible) {
    return finalizePlan(
      {
        decision: 'ROUTE_TO_HEAVY_QUEUE',
        optimizerPolicy: 'allow_buffered_if_budget',
        analyzerDepth: 'structural_only',
        workerProfile: 'heavy',
        selectedProcessingPath: 'fast_in_memory',
        concurrencyWeight: 2,
      },
      reasonCodes,
      opts,
      assessment,
    );
  }

  // 6) Other non-streaming risk (quantized/interleaved) → degraded analysis.
  if (nonStreamingRisk) {
    return finalizePlan(
      {
        decision: 'ALLOW_WITH_DEGRADED_ANALYSIS',
        optimizerPolicy: 'prefer_streaming',
        analyzerDepth: 'skip_expensive_geometry_checks',
        workerProfile: 'default',
        selectedProcessingPath: 'fast_in_memory',
        concurrencyWeight: 1,
      },
      reasonCodes,
      opts,
      assessment,
    );
  }

  // 7) Fast in-memory path — safe geometry, fits the budget.
  return finalizePlan(
    {
      decision: 'ALLOW',
      optimizerPolicy: 'prefer_streaming',
      analyzerDepth: 'full',
      workerProfile: 'default',
      selectedProcessingPath: 'fast_in_memory',
      concurrencyWeight: 1,
    },
    reasonCodes,
    opts,
    assessment,
  );
}

type PlanCore = {
  decision: ProcessingDecision;
  optimizerPolicy: OptimizerPolicy;
  analyzerDepth: AnalyzerDepth;
  workerProfile: ProcessingPlan['workerProfile'];
  selectedProcessingPath: SelectedProcessingPath;
  concurrencyWeight: number;
};

function finalizePlan(
  core: PlanCore,
  reasonCodes: Set<string>,
  opts: ProcessingPlanOptions,
  assessment: MemoryAssessment | undefined,
): ProcessingPlan {
  return {
    schemaVersion: SCHEMA_VERSION,
    decision: core.decision,
    optimizerPolicy: core.optimizerPolicy,
    analyzerDepth: core.analyzerDepth,
    workerProfile: core.workerProfile,
    selectedProcessingPath: core.selectedProcessingPath,
    ...(opts.memoryBudgetMb ? { memoryBudgetMb: opts.memoryBudgetMb } : {}),
    ...(opts.timeoutBudgetMs ? { timeoutBudgetMs: opts.timeoutBudgetMs } : {}),
    concurrencyWeight: core.concurrencyWeight,
    ...(assessment
      ? {
          estimatedPeakMemoryMb: assessment.estimatedPeakMemoryMb,
          ...(assessment.effectiveFastPathBudgetMb !== undefined
            ? { effectiveBudgetMb: assessment.effectiveFastPathBudgetMb }
            : {}),
          memoryAssessment: assessment,
        }
      : {}),
    reasonCodes: [...reasonCodes],
  };
}

/** Pure memory-admission math — no runtime/OS access; inputs come from opts. */
export function assessMemory(
  facts: SceneMetadataFacts,
  opts: ProcessingPlanOptions,
): MemoryAssessment {
  const systemReservedFloorMb = positiveOr(opts.systemFloorMb, DEFAULT_SYSTEM_FLOOR_MB);
  const fastPathSafetyRatio = clamp(
    opts.fastPathSafetyRatio ?? DEFAULT_FAST_PATH_SAFETY_RATIO,
    0.1,
    1,
  );
  const estimatedPeakMemoryMb = Math.ceil(estimatePeakMemoryBytes(facts) / MB_BYTES);

  // Budget is CAPACITY, not momentary free RAM. `os.freemem()` is a poor
  // capacity signal — the OS keeps most RAM in reclaimable page cache, so on a
  // busy box `freemem` is routinely far below total even when plenty is usable.
  // Using it (minus an 8GB floor) collapsed the budget to ~0 and wrongly routed
  // even small files to External Merge. Base it on an explicit configured
  // budget and/or total RAM minus the reserved floor; live free-RAM pressure is
  // handled separately by the runtime watchdog.
  const candidates: number[] = [];
  if (opts.memoryBudgetMb !== undefined && opts.memoryBudgetMb > 0) {
    candidates.push(opts.memoryBudgetMb);
  }
  if (opts.totalMemoryMb !== undefined && opts.totalMemoryMb > 0) {
    candidates.push(Math.max(0, opts.totalMemoryMb - systemReservedFloorMb));
  }
  const budgetKnown = candidates.length > 0;
  const effectiveFastPathBudgetMb = budgetKnown
    ? Math.floor(Math.min(...candidates) * fastPathSafetyRatio)
    : undefined;

  return {
    ...(opts.totalMemoryMb !== undefined ? { totalMemoryMb: opts.totalMemoryMb } : {}),
    ...(opts.freeMemoryMb !== undefined ? { freeMemoryMb: opts.freeMemoryMb } : {}),
    ...(opts.memoryBudgetMb !== undefined ? { configuredMemoryBudgetMb: opts.memoryBudgetMb } : {}),
    systemReservedFloorMb,
    fastPathSafetyRatio,
    ...(effectiveFastPathBudgetMb !== undefined ? { effectiveFastPathBudgetMb } : {}),
    estimatedPeakMemoryMb,
    budgetKnown,
  };
}

/**
 * Estimate the peak RAM the fast in-memory optimizer/packager would need.
 * Geometry-driven when facts are strong, with a file-size floor for thin
 * metadata, inflated when confidence is low. Calibrated by soak later.
 */
export function estimatePeakMemoryBytes(facts: SceneMetadataFacts): number {
  const geometryBytes = facts.geometry?.estimatedDecodedGeometryBytes ?? 0;
  const textureBytes =
    facts.textures?.estimatedDecodedTextureBytes ??
    facts.textures?.estimatedCompressedImageBytes ??
    0;
  const sizeBytes = facts.source?.sizeBytes ?? 0;
  const geometryDriven = geometryBytes * GEOMETRY_WORKING_MULTIPLIER + textureBytes;
  const fileFloor = sizeBytes * FILE_SIZE_PEAK_FALLBACK_MULTIPLIER;
  let bytes = Math.max(geometryDriven, fileFloor);
  if (facts.estimateConfidence === 'low') {
    bytes = Math.ceil(bytes * LOW_CONFIDENCE_PEAK_INFLATION);
  }
  return bytes;
}

function positiveOr(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

// ---------------------------------------------------------------------------
// C3 Phase 4–5: runtime routing + worker-side memory recheck (pure helpers).
// ---------------------------------------------------------------------------

export type ProcessingRouteAction =
  | 'process_fast'
  | 'process_heavy'
  | 'requires_attention'
  | 'reject';

export type ProcessingRouteFlags = {
  /** Whether the model-processing-heavy lane may be used at all. */
  heavyLaneEnabled: boolean;
  /** Whether a safe External Merge executor exists (Phase 6). */
  externalMergeEnabled: boolean;
};

export type MemoryClass = 'small' | 'medium' | 'large' | 'over_budget' | 'unknown';

export type ProcessingRoute = {
  action: ProcessingRouteAction;
  /** Target BullMQ queue when action runs a job; absent for reject/requires_attention. */
  queueName?: string;
  reason: string;
  memoryClass: MemoryClass;
};

/** Coarse RAM headroom bucket for diagnostics + C1 re-enqueue hints. */
export function memoryClassOf(plan: ProcessingPlan): MemoryClass {
  const peak = plan.estimatedPeakMemoryMb;
  const budget = plan.effectiveBudgetMb;
  if (
    !plan.memoryAssessment?.budgetKnown ||
    peak === undefined ||
    budget === undefined ||
    budget <= 0
  ) {
    return 'unknown';
  }
  const ratio = peak / budget;
  if (ratio > 1) return 'over_budget';
  if (ratio > 0.66) return 'large';
  if (ratio > 0.33) return 'medium';
  return 'small';
}

/**
 * Map a {@link ProcessingPlan} to a runtime route. Pure + stateless: it does
 * NOT consider whether another heavy job is currently running — admission for
 * "is there enough RAM right now" is a separate, per-job concern
 * ({@link checkRuntimeMemorySafety}). So a second heavy file is never blocked
 * merely because a first one exists.
 *
 * Until External Merge exists, an external-merge-required plan is routed to
 * `requires_attention` (never the old unsafe in-memory path).
 */
export function resolveProcessingRoute(
  plan: ProcessingPlan,
  flags: ProcessingRouteFlags,
): ProcessingRoute {
  const memoryClass = memoryClassOf(plan);
  if (plan.decision === 'REJECT') {
    return { action: 'reject', reason: 'integrity_or_unsupported', memoryClass };
  }
  if (plan.decision === 'REQUIRE_MANUAL_OR_ASYNC_PROCESSING') {
    return {
      action: 'requires_attention',
      reason: plan.reasonCodes.join(',') || 'manual_async',
      memoryClass,
    };
  }
  const wantsExternalMerge =
    plan.optimizerPolicy === 'require_external_merge' ||
    plan.selectedProcessingPath === 'external_merge';
  if (wantsExternalMerge) {
    // No executor enabled → controlled requires-attention (never the old path).
    if (!flags.externalMergeEnabled) {
      return {
        action: 'requires_attention',
        reason: 'external_merge_required_but_unavailable',
        memoryClass,
      };
    }
    // External Merge is bounded-memory and safe to run on the shared worker, so
    // a dedicated heavy lane is optional: use it when enabled, else run inline
    // on the normal queue.
    if (flags.heavyLaneEnabled) {
      return {
        action: 'process_heavy',
        queueName: HEAVY_QUEUE,
        reason: 'external_merge_heavy_lane',
        memoryClass,
      };
    }
    return {
      action: 'process_fast',
      queueName: FAST_QUEUE,
      reason: 'external_merge_inline',
      memoryClass,
    };
  }
  return {
    action: 'process_fast',
    queueName: FAST_QUEUE,
    reason: 'fast_in_memory',
    memoryClass,
  };
}

export type RuntimeMemoryCheck = {
  safe: boolean;
  freeMemoryMb?: number;
  effectiveBudgetMb?: number;
  reason: string;
};

/**
 * Worker-side recheck right before expensive processing: does the worker's
 * capacity still admit a job whose estimated peak is `estimatedPeakMemoryMb`?
 *
 * Capacity = configured budget and/or total RAM minus the reserved floor — NOT
 * momentary `os.freemem()` (which is a misleading capacity signal and caused
 * small files to be wrongly rejected). Live free-RAM pressure during the run is
 * caught by the runtime watchdog, not here. When no budget signal is available
 * we cannot prove the job is unsafe, so we allow it (size alone never blocks)
 * and flag `memory_budget_unknown`.
 */
export function checkRuntimeMemorySafety(
  estimatedPeakMemoryMb: number,
  opts: ProcessingPlanOptions,
): RuntimeMemoryCheck {
  const floor = positiveOr(opts.systemFloorMb, DEFAULT_SYSTEM_FLOOR_MB);
  const ratio = clamp(opts.fastPathSafetyRatio ?? DEFAULT_FAST_PATH_SAFETY_RATIO, 0.1, 1);
  const candidates: number[] = [];
  if (opts.memoryBudgetMb !== undefined && opts.memoryBudgetMb > 0)
    candidates.push(opts.memoryBudgetMb);
  if (opts.totalMemoryMb !== undefined && opts.totalMemoryMb > 0) {
    candidates.push(Math.max(0, opts.totalMemoryMb - floor));
  }
  if (candidates.length === 0) {
    return { safe: true, freeMemoryMb: opts.freeMemoryMb, reason: 'memory_budget_unknown' };
  }
  const effectiveBudgetMb = Math.floor(Math.min(...candidates) * ratio);
  const safe = estimatedPeakMemoryMb <= effectiveBudgetMb;
  return {
    safe,
    freeMemoryMb: opts.freeMemoryMb,
    effectiveBudgetMb,
    reason: safe ? 'within_budget' : 'insufficient_memory_budget_at_recheck',
  };
}

export function createRuntimeProcessingReport(input: {
  metadataFacts?: SceneMetadataFacts;
  processingPlan?: ProcessingPlan;
  optimizer?: RuntimeProcessingReport['optimizer'];
  analyzer?: RuntimeProcessingReport['analyzer'];
  memory?: RuntimeProcessingReport['memory'];
  warnings?: string[];
  errors?: string[];
}): RuntimeProcessingReport {
  return {
    schemaVersion: SCHEMA_VERSION,
    ...input,
  };
}

function withRisk(
  facts: SceneMetadataFacts,
  code: string,
  severity: RiskSignal['severity'],
  message: string,
  confidence: RiskSignal['confidence'],
): SceneMetadataFacts {
  return {
    ...facts,
    riskSignals: [...(facts.riskSignals ?? []), { code, severity, message, confidence }],
  };
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

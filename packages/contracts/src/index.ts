import type {
  ConversionProvider,
  ModelSourceFormat,
  ModelVersionStatus,
  ProcessingJobStatus,
  ProcessingJobType,
  SceneIssueSeverity,
  SceneIssueSource,
  SceneIssueStatus,
  SceneIssueType,
} from '@viewmark/shared';

// -----------------------------------------------------------------------------
// Auth + tenancy
// -----------------------------------------------------------------------------

/** Stable workspace role enum echoed to the client. EDITOR is the
 *  baseline "team member" role; ADMIN/OWNER tiers exist for future
 *  workspace-settings access. */
export type WorkspaceRoleDto = 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER';

export type UserDto = {
  id: string;
  email: string;
  name: string | null;
  createdAt: string;
};

export type WorkspaceDto = {
  id: string;
  name: string;
  slug: string;
  role: WorkspaceRoleDto;
};

/**
 * Shape returned by `GET /auth/me` and the `/auth/login` + `/auth/register`
 * responses. `activeWorkspaceId` is the dashboard's default workspace —
 * the first membership in `workspaces` (deterministic for now; full
 * picker lands later).
 */
export type AuthSessionDto = {
  user: UserDto;
  workspaces: WorkspaceDto[];
  activeWorkspaceId: string | null;
};

export type ProjectDto = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  activeModelVersionId: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaginatedResponseDto<T> = {
  items: T[];
  page: {
    limit: number;
    offset: number;
    hasMore: boolean;
  };
};

/**
 * Queue-capacity snapshot for upload backpressure. When `accepting` is false
 * the client should pause submitting new uploads until it flips back true.
 */
export type ProcessingCapacityDto = {
  accepting: boolean;
  /** Combined pending+active jobs across the conversion + processing queues. */
  depth: number;
  highWater: number;
  lowWater: number;
};

export type ModelVersionDto = {
  id: string;
  projectId: string;
  version: number;
  status: ModelVersionStatus;
  sourceFormat: ModelSourceFormat;
  originalFileName: string;
  originalSize: number;
  errorMessage: string | null;
  conversionProvider: ConversionProvider | null;
  conversionStartedAt: string | null;
  conversionFinishedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PaginatedModelVersionsDto = PaginatedResponseDto<ModelVersionDto>;

/**
 * Instruction returned by `POST /projects/:id/model-versions/init`. The
 * browser PUTs the raw file bytes to `url`, echoing every header in `headers`
 * (notably `content-type`, which is part of the S3 signature), then calls the
 * `complete` endpoint.
 *
 *  - S3/MinIO: `url` is a presigned PUT URL pointing straight at the bucket,
 *    so bytes never traverse the API process.
 *  - Local dev: `url` points at the API's `/local-upload/<key>` proxy route.
 */
export type SignedUploadDto = {
  url: string;
  method: 'PUT';
  headers?: Record<string, string>;
  /** Only the local API proxy needs the browser session cookie. */
  credentials?: 'include';
};

/**
 * Response from `POST /projects/:id/model-versions/init`. The `ModelVersion`
 * row already exists (status `UPLOADING`); it transitions to `QUEUED` only
 * after the matching `complete` call confirms the bytes landed in storage.
 */
export type InitUploadResponseDto = {
  modelVersion: ModelVersionDto;
  upload: SignedUploadDto;
};

export type ShareLinkDto = {
  id: string;
  shareId: string;
  projectId: string;
  allowComments: boolean;
  expiresAt: string | null;
  createdAt: string;
  revokedAt: string | null;
};

export type CommentReplyDto = {
  id: string;
  commentId: string;
  authorUserId: string | null;
  authorName: string | null;
  body: string;
  createdAt: string;
  updatedAt: string;
};

export type CommentDto = {
  id: string;
  modelVersionId: string;
  authorUserId: string | null;
  authorName: string | null;
  body: string;
  meshName: string | null;
  position: { x: number; y: number; z: number };
  normal: { x: number; y: number; z: number } | null;
  camera: {
    position: { x: number; y: number; z: number };
    target: { x: number; y: number; z: number };
    fov?: number;
  } | null;
  resolved: boolean;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  replies: CommentReplyDto[];
};

export type ProcessingJobDto = {
  id: string;
  modelVersionId: string;
  type: ProcessingJobType;
  status: ProcessingJobStatus;
  attempts: number;
  errorMessage: string | null;
  createdAt: string;
};

/**
 * Whitelisted fields from ProcessingJob.metadata that are SAFE to render in
 * the dashboard. Excludes anything that might leak host paths or credentials
 * to the public viewer payload.
 */
/**
 * One MAXScript attempt to flip a glTF Exporter option that controls
 * texture embedding. The exporter's option API has changed across
 * 3ds Max 2023/2024/2025/2026/2027 — the dashboard surfaces this list
 * so an operator can tell which property name the installed version
 * actually understands.
 *
 *   - `label` — the property the MAXScript tried, e.g.
 *     `"GLTF_Export.embedImages=true"`. INI-path tails are stripped at
 *     the worker so this never carries a Windows directory.
 *   - `ok` — true if MAXScript didn't throw on the assignment.
 *   - `detail` — short message: `"set"` on success or a trimmed
 *     MAXScript exception on failure.
 */
export type EmbeddingAttemptDto = {
  label: string;
  ok: boolean;
  detail?: string;
};

/**
 * Sanitized texture diagnostics produced by the MAXScript export +
 * the converter worker. Safe to render on the dashboard:
 *   - `missingTextureBasenames` are filenames, NEVER absolute paths.
 *   - `embeddingAttempts[*].label` is property name only — install
 *     paths from INI fallbacks are stripped at the worker.
 *   - Arrays are capped at the worker before the DTO is built.
 *   - No host paths, no env vars, no command strings here.
 */
export type TextureDiagnosticsDto = {
  bitmapTextureCount: number;
  existingBitmapCount: number;
  missingTextureCount: number;
  missingTextureBasenames: string[];
  unsupportedMaterialClasses: string[];
  textureEmbeddingAttempted: boolean;
  /** 'attempted-embed' | 'exporter-default' | 'unknown' — best-effort label. */
  textureEmbeddingMode: string;
  embeddingAttempts: EmbeddingAttemptDto[];
  /**
   * Asset-relink stage results — MAXScript scanned the converter worker's
   * asset roots for textures referenced by basename in the .max file.
   * Only populated for MAX_ARCHIVE conversions and any plain .max conversion
   * where the worker supplied search roots. `null` means "relink stage
   * did not run" (legacy reports), not "found nothing".
   */
  relink: TextureRelinkDto | null;
};

/**
 * Asset-relink diagnostics. The MAXScript walks `assetSearchRoots`,
 * indexes textures by basename, and rewrites any `BitmapTexture.filename`
 * that didn't resolve on the host. We never expose the full re-linked
 * path — basenames only — because the search roots contain temp-dir
 * paths that must not leak to the dashboard.
 */
export type TextureRelinkDto = {
  missingTextureCountBeforeRelink: number;
  relinkedTextureCount: number;
  missingTextureCountAfterRelink: number;
  /** Basenames the relink scan resolved. Capped at the worker. */
  relinkedTextureBasenames: string[];
  /** How many roots MAXScript walked. Useful as a sanity hint. */
  assetSearchRootCount: number;
};

/**
 * Sanitized archive-stage metadata. Only present on MAX_ARCHIVE
 * conversions. Counts and sizes are derived BEFORE extraction (from
 * the central directory) so they're trustworthy without a second pass.
 */
export type ArchiveDiagnosticsDto = {
  archiveFileCount: number;
  archiveCompressedBytes: number;
  archiveUncompressedBytes: number;
  maxFileBasename: string;
  textureCandidateCount: number;
  assetSearchRootCount: number;
  /** Entries rejected for unsafe paths, traversal, symlinks, etc. */
  rejectedEntries: number;
};

/**
 * Material normalization v1 (opt-in, off by default). Reports what the
 * MAXScript proxy step touched. Off → all zero. The intent is to make
 * the most common V-Ray/Corona diffuse-only failure cases survive a
 * glTF roundtrip without changing the original .max file.
 */
export type MaterialNormalizationDto = {
  normalizedMaterialCount: number;
  normalizedMaterialClasses: string[];
  /** Rough qualitative tag: 'low' | 'medium' | 'high' | 'unknown'. */
  fallbackMaterialRisk: string;
};

/**
 * Split-export diagnostics. Reports the strategy actually used (after
 * auto-selection) and per-part stats. Empty `parts` means the export
 * ran whole-scene (`off` strategy).
 */
export type SplitExportDto = {
  /** 'off' | 'selected' | 'merge' | 'auto-selected'. */
  splitStrategy: string;
  splitBatchNodes: number;
  partsCount: number;
  /** Basenames of part GLBs (e.g. `part.000.glb`). Never full paths. */
  partBasenames: string[];
  partOutputSizes: number[];
  /** Per-part `exportFile` durations in ms. */
  partDurations: number[];
  totalOutputSize: number;
  mergeStatus: 'not-applicable' | 'pending' | 'merged' | 'failed';
};

export type ConversionAttemptMetadataDto = {
  mode: string | null;
  platform: string | null;
  inputFileSize: number | null;
  outputFileSize: number | null;
  /** Path to the MAXScript on the converter host. Dashboard-only, never in viewer payload. */
  scriptPath: string | null;
  /** Temp dir used by the windows-local converter. Dashboard-only. */
  tempDir: string | null;
  /** Full spawn command. Dashboard-only. */
  command: string | null;
  /**
   * Sanitized texture diagnostics from the MAXScript export. `null`
   * when the report.json was missing / unparseable or the conversion
   * provider doesn't produce one (mock, native GLB).
   */
  textureDiagnostics: TextureDiagnosticsDto | null;
  /** Archive-stage diagnostics. Only set for `MAX_ARCHIVE` conversions. */
  archive: ArchiveDiagnosticsDto | null;
  /** Material proxy normalization. `null` when the stage didn't run. */
  materialNormalization: MaterialNormalizationDto | null;
  /** Split-export results. `null` when the strategy was `off`. */
  splitExport: SplitExportDto | null;
  notes: Record<string, unknown> | null;
  startedAt: string | null;
  finishedAt: string | null;
  durationMs: number | null;
};

/**
 * Dashboard-only conversion report. Combines the user-visible ModelVersion
 * timing with the operator-facing job metadata.
 *
 * Returned by `GET /model-versions/:id/conversion-report`. Never embedded
 * in the public viewer payload because `attempt.tempDir`, `attempt.command`
 * and `attempt.scriptPath` can carry host paths.
 */
export type ConversionReportDto = {
  modelVersionId: string;
  sourceFormat: ModelSourceFormat;
  status: ModelVersionStatus;
  conversionProvider: ConversionProvider | null;
  conversionStartedAt: string | null;
  conversionFinishedAt: string | null;
  durationMs: number | null;
  originalFileName: string;
  originalSize: number;
  errorMessage: string | null;
  /** True when conversion-logs were captured (windows-local mode). */
  hasLogs: boolean;
  /** Storage key for the captured logs. Dashboard-only. */
  logsKey: string | null;
  job: {
    id: string;
    type: ProcessingJobType;
    status: ProcessingJobStatus;
    attempts: number;
    createdAt: string;
  } | null;
  attempt: ConversionAttemptMetadataDto | null;
};

export type SceneIssueDto = {
  id: string;
  modelVersionId: string;
  type: SceneIssueType;
  severity: SceneIssueSeverity;
  title: string;
  description: string;
  meshName: string | null;
  position: { x: number; y: number; z: number } | null;
  /**
   * Free-form per-issue metadata. Dashboard-only — never embedded in the
   * public viewer payload because it can carry full host paths (missing
   * textures from windows-local conversion, etc.).
   */
  metadata: Record<string, unknown> | null;
  source: SceneIssueSource;
  status: SceneIssueStatus;
  createdAt: string;
  updatedAt: string;
  resolvedAt: string | null;
};

export type PaginatedSceneIssuesDto = PaginatedResponseDto<SceneIssueDto>;

export type SceneIssueSummaryDto = {
  total: number;
  open: number;
  ignored: number;
  resolved: number;
  bySeverity: { INFO: number; WARNING: number; CRITICAL: number };
};

/**
 * Dashboard-only snapshot persisted on `ModelVersion.metadata.sceneAnalysis`
 * by the worker after each successful READY transition. Public viewer
 * does NOT receive this — it computes its own client-side metadata.
 */
export type ScenePerformanceTier = 'good' | 'medium' | 'heavy';

export type PersistedPerMeshEntryDto = {
  name: string;
  vertexCount?: number;
  triangleCount?: number;
  materialName?: string;
  bounds?: {
    min: { x: number; y: number; z: number };
    max: { x: number; y: number; z: number };
    center: { x: number; y: number; z: number };
    size: { x: number; y: number; z: number };
    diagonal: number;
  };
};

export type PersistedSceneAnalysisDto = {
  version: number;
  analyzedAt: string;
  source: 'scene-analyzer';
  summary: {
    meshCount: number;
    renderableMeshCount: number;
    materialCount: number;
    textureCount: number;
    vertexCount: number;
    triangleCount: number;
    rootNodeCount: number;
    sceneCount: number;
    fileSize: number;
    bounds: {
      min: { x: number; y: number; z: number };
      max: { x: number; y: number; z: number };
      size: { x: number; y: number; z: number };
      diagonal: number;
    } | null;
    performance: ScenePerformanceTier;
  };
  perMesh: PersistedPerMeshEntryDto[];
  perMeshTruncated: boolean;
  originalPerMeshCount: number;
  limit: number;
};

/**
 * Response from `GET /model-versions/:id/scene-analysis`.
 *
 * Always 200. The dashboard reads `available` to decide whether to
 * render "Not analyzed yet" vs. the full panel, and `error` to surface
 * a re-run failure side-by-side with the last good snapshot.
 */
export type SceneAnalysisResponseDto = {
  modelVersionId: string;
  available: boolean;
  sceneAnalysis: PersistedSceneAnalysisDto | null;
  error: { message: string; analyzedAt: string } | null;
  /**
   * Most recent failure from the AI summary step, if any. Independent of
   * `error` — the deterministic analysis can succeed while AI summary
   * fails (or vice versa). `null` after a successful AI summary run.
   */
  aiSummaryError: {
    message: string;
    generatedAt: string;
    model: string | null;
  } | null;
  /**
   * Operator-only summary of the ViewMark Scene Package the worker built
   * from the processed GLB. The numbers complement
   * `sceneAnalysis.summary.textureCount` (which counts source textures
   * in the GLB): `extractedTextures` says how many ended up in the v1
   * scene package, and `skippedTextures` is the difference. `warnings`
   * are sanitized — they carry material names and codes, never file
   * paths.
   */
  scenePackage: {
    extractedTextures: number;
    skippedTextures: number;
    warnings: Array<{ code: string; message: string }>;
  } | null;
};

/**
 * Response from `POST /model-versions/:id/ai-summary/regenerate`.
 *
 * Discriminated by `status`:
 *  - `persisted` — AI ran, parsed cleanly, and the new `ai.summary`
 *    SceneIssue replaced the previous one (if any).
 *  - `skipped`   — provider was disabled (no API key, AI_SUMMARY_DISABLED,
 *    etc.). Caller surfaces a soft "AI is off" badge.
 *  - `failed`    — provider/parse/DB failure. The PREVIOUS valid summary
 *    is preserved on the version; the error is also recorded on
 *    `metadata.aiSummaryError` so it survives a page refresh.
 */
export type AiSummaryRegenerateResponseDto =
  | {
      status: 'persisted';
      issueId: string;
      model: string;
      promptVersion: number;
      issueCountUsed: number;
      perMeshCountUsed: number;
    }
  | { status: 'skipped'; reason: string }
  | { status: 'failed'; error: string };

/**
 * Trimmed shape we put in the public viewer payload. Excludes timestamps,
 * status (only OPEN issues are shipped), and source (always RULE/AI from
 * the viewer's perspective).
 */
export type ViewerSceneIssueDto = {
  id: string;
  type: SceneIssueType;
  severity: SceneIssueSeverity;
  title: string;
  description: string;
  meshName: string | null;
  position: { x: number; y: number; z: number } | null;
};

/**
 * Paged response from `GET /share-links/:shareId/issues`.
 * The full issues list is fetched lazily when the viewer side panel opens,
 * rather than up-front in the share-link payload (which used to carry all
 * 12 000+ issues for large scenes).
 */
export type ViewerIssuesPageDto = {
  shareId: string;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  issues: ViewerSceneIssueDto[];
};

/**
 * Public pointer to the WebGPU-native scene package the viewer should
 * load first. `modelUrl` (legacy processed GLB) is kept as a fallback
 * so the Babylon dev-only path still works behind `?engine=babylon`.
 */
export type ViewerAssetDto = {
  type: 'viewmark-scene-package';
  /** Schema version of the package — viewer refuses to load incompatible versions. */
  version: number;
  /** Browser-fetchable URL of the manifest. Chunks are resolved relative to it. */
  manifestUrl: string;
};

export type ViewerSceneDto = {
  projectName: string;
  allowComments: boolean;
  modelVersion: Pick<ModelVersionDto, 'id' | 'version' | 'sourceFormat'> & {
    /** Processed GLB — fallback / dev-only Babylon engine path. */
    modelUrl: string;
    /** New WebGPU-native scene package. Null when the worker hasn't packaged this version yet. */
    viewerAsset: ViewerAssetDto | null;
  };
  comments: CommentDto[];
  /**
   * Top-severity issues for the pin overlay only (capped at 50). The full
   * list is fetched lazily via `GET /share-links/:shareId/issues` when the
   * side panel opens. Use `issueCount` to know the total.
   */
  issues: ViewerSceneIssueDto[];
  /** Total OPEN issue count (excludes ai.summary). Used to render the HUD
   * badge without loading the full list. */
  issueCount: number;
};

export type ViewerPayloadDto = ViewerSceneDto & { shareId: string };
export type PreviewPayloadDto = ViewerSceneDto & { shareId: null };

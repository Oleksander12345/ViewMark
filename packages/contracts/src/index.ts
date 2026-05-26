import type {
  ConversionProvider,
  ModelSourceFormat,
  ModelVersionStatus,
  ProcessingJobStatus,
  ProcessingJobType,
} from '@viewmark/shared';

export type ProjectDto = {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  activeModelVersionId: string | null;
  createdAt: string;
  updatedAt: string;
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

/** Public viewer payload — everything the share link needs, nothing more. */
export type ViewerPayloadDto = {
  shareId: string;
  projectName: string;
  allowComments: boolean;
  modelVersion: ModelVersionDto & {
    modelUrl: string;
  };
  comments: CommentDto[];
};

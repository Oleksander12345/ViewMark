import { z } from 'zod';

const vec3 = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  z: z.number().finite(),
});

const cameraSnapshot = z.object({
  position: vec3,
  target: vec3,
  fov: z.number().finite().optional(),
});

export const createCommentSchema = z.object({
  body: z.string().min(1).max(4000),
  authorName: z.string().min(1).max(120).optional().nullable(),
  meshName: z.string().max(200).optional().nullable(),
  position: vec3,
  normal: vec3.optional().nullable(),
  camera: cameraSnapshot.optional().nullable(),
});
export type CreateCommentInput = z.infer<typeof createCommentSchema>;

export const updateCommentSchema = z.object({
  body: z.string().min(1).max(4000).optional(),
  resolved: z.boolean().optional(),
});
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>;

export const createReplySchema = z.object({
  body: z.string().min(1).max(4000),
  authorName: z.string().min(1).max(120).optional().nullable(),
});
export type CreateReplyInput = z.infer<typeof createReplySchema>;

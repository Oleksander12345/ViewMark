import { z } from 'zod';

import { MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT } from '../constants';
import { MODEL_SOURCE_FORMATS, MODEL_VERSION_STATUSES } from '../enums';

export const modelSourceFormatSchema = z.enum(MODEL_SOURCE_FORMATS);
export type ModelSourceFormatValue = z.infer<typeof modelSourceFormatSchema>;

export const modelVersionStatusSchema = z.enum(MODEL_VERSION_STATUSES);
export type ModelVersionStatusValue = z.infer<typeof modelVersionStatusSchema>;

/**
 * Body of `POST /projects/:id/model-versions/init` — the metadata the API
 * needs to mint a presigned upload URL. The actual bytes are uploaded
 * directly to storage afterwards, so no buffer is sent here.
 *
 * The size ceiling is the LOOSEST among accepted formats so the schema
 * doesn't reject a legitimate 3 GB MAX archive. The API enforces the
 * per-format cap in `FilesService.validateModelUpload` once it sees the
 * filename — that's where rejection becomes a clean 400 with the right
 * limit in the message.
 */
export const initUploadSchema = z.object({
  fileName: z.string().min(1).max(260),
  size: z
    .number()
    .int()
    .positive()
    .max(MAX_ARCHIVE_UPLOAD_BYTES_DEFAULT),
  contentType: z.string().max(255).optional(),
});
export type InitUploadInput = z.infer<typeof initUploadSchema>;

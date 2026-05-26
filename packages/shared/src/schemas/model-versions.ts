import { z } from 'zod';

import { MODEL_SOURCE_FORMATS, MODEL_VERSION_STATUSES } from '../enums';

export const modelSourceFormatSchema = z.enum(MODEL_SOURCE_FORMATS);
export type ModelSourceFormatValue = z.infer<typeof modelSourceFormatSchema>;

export const modelVersionStatusSchema = z.enum(MODEL_VERSION_STATUSES);
export type ModelVersionStatusValue = z.infer<typeof modelVersionStatusSchema>;

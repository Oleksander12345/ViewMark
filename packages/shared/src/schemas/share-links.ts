import { z } from 'zod';

export const createShareLinkSchema = z.object({
  allowComments: z.boolean().default(true),
  expiresAt: z.coerce.date().optional().nullable(),
});
export type CreateShareLinkInput = z.infer<typeof createShareLinkSchema>;

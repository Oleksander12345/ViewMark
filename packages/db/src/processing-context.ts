import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';

export type ProcessingContext = {
  process_id: string;
  actor_id?: string;
};

type ProcessingDatabaseObserver = (
  event: string,
  attributes: ProcessingContext & {
    lifecycle_event: string;
    outcome: 'success' | 'failed';
    duration_ms: number;
  },
  failed: boolean,
) => void;

export const processingDatabaseScope = new AsyncLocalStorage<{
  context: ProcessingContext;
  observe: ProcessingDatabaseObserver;
}>();

export function processingContextFor(modelVersionId: string, actorId?: string): ProcessingContext {
  return {
    process_id: correlationId('model-processing', modelVersionId),
    ...(actorId && { actor_id: processingActorId(actorId) }),
  };
}

export function processingActorId(actorId: string): string {
  return correlationId('processing-actor', actorId);
}

function correlationId(namespace: string, id: string): string {
  return createHash('sha256').update(namespace).update('\0').update(id).digest('hex');
}

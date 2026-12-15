import { processingContextFor, processingDatabaseScope } from '@viewmark/db';
import {
  Counter,
  createRegistry,
  extractTraceContext,
  Histogram,
  logCorrelation,
  SpanKind,
  SpanStatusCode,
  processingLog,
  trace,
} from '@viewmark/observability';
import type { Job } from 'bullmq';
import { createServer, type Server } from 'node:http';

import type { ModelProcessingJobData, ProcessModelResult } from './jobs/process-model';

const registry = createRegistry();
const jobs = new Counter({
  name: 'viewmark_worker_jobs_total',
  help: 'Model processing attempts by queue and domain outcome.',
  labelNames: ['queue', 'outcome'] as const,
  registers: [registry],
});
const jobTime = new Histogram({
  name: 'viewmark_worker_job_duration_seconds',
  help: 'Model processing attempt duration.',
  labelNames: ['queue'] as const,
  registers: [registry],
});
const queueTime = new Histogram({
  name: 'viewmark_worker_job_age_seconds',
  help: 'Time since enqueue when an attempt starts, including prior backoff for retries.',
  labelNames: ['queue'] as const,
  registers: [registry],
});

export function startWorkerMetrics(): Server | undefined {
  if (process.env.VIEWMARK_METRICS_ENABLED !== '1') return;
  return createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/metrics') {
      response.writeHead(404).end();
      return;
    }
    void registry.metrics().then(
      (body) => response.writeHead(200, { 'Content-Type': registry.contentType }).end(body),
      () => response.writeHead(503).end(),
    );
  }).listen(9464, '0.0.0.0');
}

export async function observeWorkerJob(
  job: Job<ModelProcessingJobData>,
  queue: string,
  run: () => Promise<ProcessModelResult>,
): Promise<ProcessModelResult> {
  const operation = {
    process_id: job.data.processId ?? processingContextFor(job.data.modelVersionId).process_id,
    ...(job.data.actorCorrelationId && { actor_id: job.data.actorCorrelationId }),
  };
  const attributes = {
    'messaging.system': 'bullmq',
    'messaging.destination.name': queue,
    'messaging.operation.type': 'process',
  };

  return logCorrelation.run(operation, () =>
    trace
      .getTracer('viewmark-worker')
      .startActiveSpan(
        'model.process',
        { kind: SpanKind.CONSUMER, attributes },
        extractTraceContext(job.data.traceContext),
        async (span) => {
          const started = performance.now();
          let outcome: ProcessModelResult['status'] = 'FAILED';
          if (Number.isFinite(job.timestamp)) {
            queueTime.observe({ queue }, Math.max(0, Date.now() - job.timestamp) / 1000);
          }
          try {
            const result = await processingDatabaseScope.run(
              { context: operation, observe: processingLog },
              run,
            );
            outcome = result.status;
            return result;
          } finally {
            const duration = performance.now() - started;
            jobs.inc({ queue, outcome });
            jobTime.observe({ queue }, duration / 1000);
            span.setAttribute('viewmark.job.outcome', outcome);
            const failed = outcome === 'FAILED' || outcome === 'REQUIRES_ATTENTION';
            if (failed) span.setStatus({ code: SpanStatusCode.ERROR });
            processingLog(
              'worker.job.finished',
              { ...attributes, outcome, duration_ms: duration },
              failed,
            );
            span.end();
          }
        },
      ),
  );
}

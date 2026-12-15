import {
  Controller,
  Get,
  Injectable,
  NotFoundException,
  type OnApplicationShutdown,
  Res,
} from '@nestjs/common';
import {
  context,
  Counter,
  createRegistry,
  extractTraceContext,
  Gauge,
  Histogram,
  logCorrelation,
  processingLog,
  SpanKind,
  SpanStatusCode,
  stopTelemetry,
  trace,
} from '@viewmark/observability';
import type { RequestHandler, Response } from 'express';
import { randomUUID } from 'node:crypto';

const registry = createRegistry();
const requests = new Counter({
  name: 'viewmark_http_requests_total',
  help: 'Completed API requests by method, route template, and status.',
  labelNames: ['method', 'route', 'status'] as const,
  registers: [registry],
});
const duration = new Histogram({
  name: 'viewmark_http_request_duration_seconds',
  help: 'Wall time for a completed API request, including streaming the response.',
  labelNames: ['method', 'route'] as const,
  registers: [registry],
});
const queueDepth = new Gauge({
  name: 'viewmark_processing_queue_depth',
  help: 'Jobs waiting, active, delayed, or prioritized in monitored queues.',
  registers: [registry],
});

export function observeQueueDepth(depth: number): void {
  queueDepth.set(depth);
}

export const observeHttp: RequestHandler = (req, res, next) => {
  if (req.path === '/metrics') return next();
  const requestId = randomUUID();
  const operation = { process_id: requestId, request_id: requestId };
  const method = req.method;
  const started = performance.now();
  const carrier = { traceparent: req.get('traceparent') };
  const tracer = trace.getTracer('viewmark-api');
  const span = tracer.startSpan(
    'HTTP request',
    { kind: SpanKind.SERVER },
    extractTraceContext(carrier),
  );
  const active = trace.setSpan(context.active(), span);
  let recorded = false;

  const record = () => {
    if (recorded) return;
    recorded = true;
    const route = typeof req.route?.path === 'string' ? req.route.path : 'unmatched';
    const status = res.writableFinished ? res.statusCode : 499;
    const elapsed = performance.now() - started;
    requests.inc({ method, route, status: String(status) });
    duration.observe({ method, route }, elapsed / 1000);
    const attributes = {
      'http.request.method': method,
      'http.route': route,
      'http.response.status_code': status,
    };
    span.updateName(`${method} ${route}`).setAttributes(attributes);
    if (status >= 500 || status === 499) span.setStatus({ code: SpanStatusCode.ERROR });
    if (route !== '/readiness' && route !== '/version') {
      logCorrelation.run(operation, () =>
        context.with(active, () =>
          processingLog('http.completed', { ...attributes, duration_ms: elapsed }, status >= 500),
        ),
      );
    }
    span.end();
  };
  res.once('finish', record);
  res.once('close', record);
  logCorrelation.run(operation, () => context.with(active, next));
};

@Controller()
export class MetricsController {
  @Get('metrics')
  async metrics(@Res() response: Response): Promise<void> {
    if (process.env.VIEWMARK_METRICS_ENABLED !== '1') throw new NotFoundException();
    response.type(registry.contentType).send(await registry.metrics());
  }
}

@Injectable()
export class ApiTelemetryLifecycle implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await stopTelemetry();
  }
}

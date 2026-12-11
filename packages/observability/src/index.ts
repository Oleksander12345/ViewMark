import {
  context,
  propagation,
  ROOT_CONTEXT,
  SpanKind,
  SpanStatusCode,
  trace,
  type Attributes,
  type Context,
  type Span,
} from '@opentelemetry/api';
import { logs, SeverityNumber } from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import { BatchLogRecordProcessor } from '@opentelemetry/sdk-logs';
import { NodeSDK } from '@opentelemetry/sdk-node';
import { collectDefaultMetrics, Counter, Gauge, Histogram, Registry } from 'prom-client';

export { context, Counter, Gauge, Histogram, SpanKind, SpanStatusCode, trace };
export type { Attributes, Context, Span };

let sdk: NodeSDK | undefined;

export function startTelemetry(serviceName: 'viewmark-api' | 'viewmark-worker'): void {
  const endpoint = process.env.VIEWMARK_OTLP_ENDPOINT;
  if (!endpoint || sdk) return;

  const base = new URL(endpoint.endsWith('/') ? endpoint : `${endpoint}/`);
  sdk = new NodeSDK({
    autoDetectResources: false,
    resource: resourceFromAttributes({
      'service.name': serviceName,
      'service.version': process.env.VIEWMARK_RELEASE_SHA ?? 'local',
    }),
    traceExporter: new OTLPTraceExporter({ url: new URL('v1/traces', base).href }),
    logRecordProcessors: [
      new BatchLogRecordProcessor(new OTLPLogExporter({ url: new URL('v1/logs', base).href }), {
        scheduledDelayMillis: 1000,
      }),
    ],
  });
  sdk.start();
}

export async function stopTelemetry(): Promise<void> {
  await sdk?.shutdown();
}

export function createRegistry(): Registry {
  const registry = new Registry();
  collectDefaultMetrics({ register: registry, prefix: 'viewmark_' });
  return registry;
}

export type TraceCarrier = { traceparent?: string };

export function captureTraceContext(): TraceCarrier | undefined {
  const carrier: TraceCarrier = {};
  propagation.inject(context.active(), carrier);
  return carrier.traceparent ? { traceparent: carrier.traceparent } : undefined;
}

export function extractTraceContext(carrier?: TraceCarrier): Context {
  // Only propagate W3C trace identity. Baggage can contain user data.
  return propagation.extract(ROOT_CONTEXT, { traceparent: carrier?.traceparent });
}

export function telemetryLog(event: string, attributes: Attributes, failed = false): void {
  if (!sdk) return;
  logs.getLogger('viewmark').emit({
    body: event,
    attributes,
    severityNumber: failed ? SeverityNumber.ERROR : SeverityNumber.INFO,
    severityText: failed ? 'ERROR' : 'INFO',
    context: context.active(),
  });
}

export function processingLog(event: string, attributes: Attributes, failed = false): void {
  const write = failed ? console.error : console.log;
  write(JSON.stringify({ ...attributes, event, ts: new Date().toISOString() }));
  telemetryLog(event, attributes, failed);
}

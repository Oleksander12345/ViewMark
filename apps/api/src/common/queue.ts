import { Queue } from 'bullmq';
import { JOB_NAMES, QUEUE_NAMES } from '@viewmark/shared';

export { JOB_NAMES, QUEUE_NAMES };

export type ModelProcessingJobData = {
  modelVersionId: string;
  processingJobId: string;
};

export type MaxConversionJobData = {
  modelVersionId: string;
  processingJobId: string;
};

export type QueueConnection = {
  host: string;
  port: number;
  password?: string;
};

let _modelProcessing: Queue<ModelProcessingJobData> | undefined;
let _maxConversion: Queue<MaxConversionJobData> | undefined;

function buildConn(conn: QueueConnection) {
  return { host: conn.host, port: conn.port, password: conn.password };
}

export function getModelProcessingQueue(conn: QueueConnection): Queue<ModelProcessingJobData> {
  if (!_modelProcessing) {
    _modelProcessing = new Queue<ModelProcessingJobData>(QUEUE_NAMES.MODEL_PROCESSING, {
      connection: buildConn(conn),
    });
  }
  return _modelProcessing;
}

export function getMaxConversionQueue(conn: QueueConnection): Queue<MaxConversionJobData> {
  if (!_maxConversion) {
    _maxConversion = new Queue<MaxConversionJobData>(QUEUE_NAMES.MAX_CONVERSION, {
      connection: buildConn(conn),
    });
  }
  return _maxConversion;
}

-- Minimal low-volume lifecycle event table for processing state transitions.
-- Runtime/debug logs remain in structured stdout/stderr and future log drains.

CREATE TABLE "ProcessingJobEvent" (
    "id" TEXT NOT NULL,
    "processingJobId" TEXT,
    "modelVersionId" TEXT NOT NULL,
    "projectId" TEXT,
    "eventType" TEXT NOT NULL,
    "workerName" TEXT,
    "queueName" TEXT,
    "bullmqJobId" TEXT,
    "step" TEXT,
    "attempt" INTEGER,
    "status" TEXT,
    "durationMs" INTEGER,
    "errorCode" TEXT,
    "errorMessage" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProcessingJobEvent_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "ProcessingJobEvent_modelVersionId_createdAt_idx" ON "ProcessingJobEvent"("modelVersionId", "createdAt");
CREATE INDEX "ProcessingJobEvent_processingJobId_createdAt_idx" ON "ProcessingJobEvent"("processingJobId", "createdAt");
CREATE INDEX "ProcessingJobEvent_eventType_createdAt_idx" ON "ProcessingJobEvent"("eventType", "createdAt");

ALTER TABLE "ProcessingJobEvent"
ADD CONSTRAINT "ProcessingJobEvent_processingJobId_fkey"
FOREIGN KEY ("processingJobId") REFERENCES "ProcessingJob"("id")
ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ProcessingJobEvent"
ADD CONSTRAINT "ProcessingJobEvent_modelVersionId_fkey"
FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id")
ON DELETE CASCADE ON UPDATE CASCADE;

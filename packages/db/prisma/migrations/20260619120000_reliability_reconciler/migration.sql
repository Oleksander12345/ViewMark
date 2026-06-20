-- Reliability hardening (Alternative B): heartbeat-based stale-job detection
-- and an explicit REQUIRES_ATTENTION terminal state for jobs the reconciler
-- could not recover within its budget.

-- AlterEnum
ALTER TYPE "ProcessingJobStatus" ADD VALUE 'REQUIRES_ATTENTION';

-- AlterTable
ALTER TABLE "ProcessingJob" ADD COLUMN "lastHeartbeatAt" TIMESTAMP(3);

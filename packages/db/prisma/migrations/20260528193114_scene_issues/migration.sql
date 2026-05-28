-- CreateEnum
CREATE TYPE "SceneIssueSeverity" AS ENUM ('INFO', 'WARNING', 'CRITICAL');

-- CreateEnum
CREATE TYPE "SceneIssueSource" AS ENUM ('RULE', 'AI', 'MANUAL');

-- CreateEnum
CREATE TYPE "SceneIssueStatus" AS ENUM ('OPEN', 'IGNORED', 'RESOLVED');

-- CreateTable
CREATE TABLE "SceneIssue" (
    "id" TEXT NOT NULL,
    "modelVersionId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "severity" "SceneIssueSeverity" NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "meshName" TEXT,
    "positionJson" JSONB,
    "metadata" JSONB,
    "source" "SceneIssueSource" NOT NULL DEFAULT 'RULE',
    "status" "SceneIssueStatus" NOT NULL DEFAULT 'OPEN',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),

    CONSTRAINT "SceneIssue_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SceneIssue_modelVersionId_status_idx" ON "SceneIssue"("modelVersionId", "status");

-- CreateIndex
CREATE INDEX "SceneIssue_modelVersionId_type_idx" ON "SceneIssue"("modelVersionId", "type");

-- CreateIndex
CREATE INDEX "SceneIssue_severity_idx" ON "SceneIssue"("severity");

-- AddForeignKey
ALTER TABLE "SceneIssue" ADD CONSTRAINT "SceneIssue_modelVersionId_fkey" FOREIGN KEY ("modelVersionId") REFERENCES "ModelVersion"("id") ON DELETE CASCADE ON UPDATE CASCADE;

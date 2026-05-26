/*
  Warnings:

  - You are about to drop the column `format` on the `ModelVersion` table. All the data in the column will be lost.
  - The `status` column on the `ModelVersion` table would be dropped and recreated. This will lead to data loss if there is data in the column.
  - Added the required column `sourceFormat` to the `ModelVersion` table without a default value. This is not possible if the table is not empty.

*/
-- CreateEnum
CREATE TYPE "ModelVersionStatus" AS ENUM ('UPLOADING', 'QUEUED', 'CONVERTING', 'OPTIMIZING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "ModelSourceFormat" AS ENUM ('GLB', 'GLTF', 'MAX', 'FBX', 'OBJ');

-- CreateEnum
CREATE TYPE "ConversionProvider" AS ENUM ('NATIVE_GLB_PASSTHROUGH', 'MOCK', 'MAXSCRIPT_3DSMAXBATCH', 'MAXSCRIPT_3DSMAX');

-- CreateEnum
CREATE TYPE "ProcessingJobType" AS ENUM ('MODEL_PROCESSING', 'MAX_CONVERSION');

-- AlterTable
ALTER TABLE "ModelVersion" DROP COLUMN "format",
ADD COLUMN     "conversionFinishedAt" TIMESTAMP(3),
ADD COLUMN     "conversionProvider" "ConversionProvider",
ADD COLUMN     "conversionStartedAt" TIMESTAMP(3),
ADD COLUMN     "sourceFormat" "ModelSourceFormat" NOT NULL,
DROP COLUMN "status",
ADD COLUMN     "status" "ModelVersionStatus" NOT NULL DEFAULT 'UPLOADING';

-- AlterTable
ALTER TABLE "ProcessingJob" ADD COLUMN     "logsKey" TEXT,
ADD COLUMN     "metadata" JSONB,
ADD COLUMN     "type" "ProcessingJobType" NOT NULL DEFAULT 'MODEL_PROCESSING';

-- DropEnum
DROP TYPE "ModelFormat";

-- DropEnum
DROP TYPE "ModelStatus";

-- CreateIndex
CREATE INDEX "ProcessingJob_type_status_idx" ON "ProcessingJob"("type", "status");

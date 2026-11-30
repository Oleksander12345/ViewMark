-- AlterEnum: generic CLI-based DCC conversion job type (apps/dcc-converter-worker)
ALTER TYPE "ProcessingJobType" ADD VALUE 'DCC_CONVERSION';

-- AlterEnum: DCC-converter-worker CLI toolchain providers
ALTER TYPE "ConversionProvider" ADD VALUE 'BLENDER_HEADLESS';
ALTER TYPE "ConversionProvider" ADD VALUE 'FBX2GLTF';
ALTER TYPE "ConversionProvider" ADD VALUE 'ASSIMP';

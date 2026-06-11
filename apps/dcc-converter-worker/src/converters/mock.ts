import { copyFile, stat } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';

import type { DccConverter } from './registry';

/**
 * Mock converter: "converts" by copying a configured sample GLB to the
 * output path. Lets the whole DCC pipeline (queue → download → convert →
 * upload → model-processing handoff) be exercised end-to-end before any
 * real CLI toolchain is installed.
 */
export const mockConverter: DccConverter = {
  id: 'mock',
  provider: 'MOCK',
  async convert({ outputPath, env }) {
    const raw = env.DCC_CONVERTER_MOCK_GLB_PATH ?? './fixtures/sample-converted.glb';
    const samplePath = isAbsolute(raw) ? raw : resolve(raw);
    let size: number;
    try {
      size = (await stat(samplePath)).size;
    } catch {
      throw new Error(
        `Mock sample GLB not found at "${samplePath}". ` +
          `Set DCC_CONVERTER_MOCK_GLB_PATH to a real .glb.`,
      );
    }
    if (size === 0) throw new Error(`Mock sample GLB at "${samplePath}" is empty`);
    await copyFile(samplePath, outputPath);
    return {
      notes: {
        mockSampleSize: size,
        note: 'Mock conversion: the GLB is a sample, not derived from the uploaded source.',
      },
    };
  },
};

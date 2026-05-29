import type {
  SceneAnalysisResponseDto,
  TextureDiagnosticsDto,
} from '@viewmark/contracts';
import { describe, expect, it } from 'vitest';

import { interpretTextureDiagnostics } from '@/app/dashboard/projects/[projectId]/conversion-report';

/**
 * The Conversion Report's "why is my model untextured?" messaging is a
 * pure function so we can lock it down without mounting React. Each of
 * the 4 canonical interpretations has its own coverage; the helper also
 * must remain quiet on a healthy scene.
 */
function diag(overrides: Partial<TextureDiagnosticsDto> = {}): TextureDiagnosticsDto {
  return {
    bitmapTextureCount: 0,
    existingBitmapCount: 0,
    missingTextureCount: 0,
    missingTextureBasenames: [],
    unsupportedMaterialClasses: [],
    textureEmbeddingAttempted: false,
    textureEmbeddingMode: 'unknown',
    embeddingAttempts: [],
    ...overrides,
  };
}

type ScenePackage = SceneAnalysisResponseDto['scenePackage'];

function pkg(extracted: number, skipped: number): NonNullable<ScenePackage> {
  return { extractedTextures: extracted, skippedTextures: skipped, warnings: [] };
}

describe('interpretTextureDiagnostics', () => {
  it('returns the empty list on a healthy textured scene', () => {
    const out = interpretTextureDiagnostics(
      diag({
        bitmapTextureCount: 3,
        existingBitmapCount: 3,
        textureEmbeddingAttempted: true,
        textureEmbeddingMode: 'attempted-embed',
      }),
      pkg(3, 0),
    );
    expect(out).toEqual([]);
  });

  it('flags "no bitmap textures in scene"', () => {
    const out = interpretTextureDiagnostics(diag({ bitmapTextureCount: 0 }), null);
    expect(out).toContainEqual({
      tone: 'info',
      text: '3ds Max did not detect bitmap textures in this scene.',
    });
  });

  it('flags missing-textures warning', () => {
    const out = interpretTextureDiagnostics(
      diag({ bitmapTextureCount: 5, missingTextureCount: 2 }),
      null,
    );
    expect(out).toContainEqual({
      tone: 'warn',
      text: 'The .max file references bitmap files that are unavailable on this machine.',
    });
  });

  it('flags "attempted but no embedded textures" only when the GLB came back empty', () => {
    const out = interpretTextureDiagnostics(
      diag({
        bitmapTextureCount: 5,
        existingBitmapCount: 5,
        textureEmbeddingAttempted: true,
        textureEmbeddingMode: 'attempted-embed',
      }),
      pkg(0, 0),
    );
    expect(out).toContainEqual({
      tone: 'warn',
      text: 'Embedding was attempted, but the exported GLB did not contain extractable textures.',
    });
  });

  it('does NOT raise "attempted but empty" when the scene legitimately had zero bitmaps', () => {
    const out = interpretTextureDiagnostics(
      diag({ bitmapTextureCount: 0, textureEmbeddingAttempted: true }),
      pkg(0, 0),
    );
    expect(out.some((m) => m.text.includes('did not contain extractable'))).toBe(false);
  });

  it('flags unsupported material classes', () => {
    const out = interpretTextureDiagnostics(
      diag({ bitmapTextureCount: 1, unsupportedMaterialClasses: ['VRayMtl'] }),
      null,
    );
    expect(out).toContainEqual({
      tone: 'warn',
      text: 'Some materials may need conversion to Standard or Physical Material.',
    });
  });

  it('stacks multiple interpretations in stable order', () => {
    const out = interpretTextureDiagnostics(
      diag({
        bitmapTextureCount: 0,
        unsupportedMaterialClasses: ['VRayMtl'],
      }),
      null,
    );
    // bitmap-zero → info first, unsupported → warn second.
    expect(out.map((m) => m.tone)).toEqual(['info', 'warn']);
  });
});

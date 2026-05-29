import { describe, expect, it } from 'vitest';

import {
  sanitizeMaxReport,
  toBasename,
  uniqueBasenames,
} from '../src/converters/report-parser';

describe('toBasename', () => {
  it('returns the basename of a Windows path', () => {
    expect(toBasename('C:\\textures\\maps\\oak.jpg')).toBe('oak.jpg');
  });

  it('returns the basename of a POSIX path', () => {
    expect(toBasename('/home/designer/work/floor.png')).toBe('floor.png');
  });

  it('handles UNC and mixed-separator paths', () => {
    expect(toBasename('\\\\server\\share\\walls\\brick.tga')).toBe('brick.tga');
    expect(toBasename('C:/textures/scratch.webp')).toBe('scratch.webp');
  });

  it('returns null for empty / non-string input', () => {
    expect(toBasename('')).toBeNull();
    expect(toBasename(null)).toBeNull();
    expect(toBasename(123)).toBeNull();
    expect(toBasename('/')).toBeNull();
  });
});

describe('uniqueBasenames', () => {
  it('dedupes by basename and preserves first-seen order', () => {
    const out = uniqueBasenames(
      [
        'C:\\a\\oak.jpg',
        'D:\\projects\\walnut.jpg',
        'C:\\b\\oak.jpg', // dup by basename
        '/tmp/marble.png',
      ],
      10,
    );
    expect(out).toEqual(['oak.jpg', 'walnut.jpg', 'marble.png']);
  });

  it('caps at the requested size without throwing', () => {
    const inputs = Array.from({ length: 100 }, (_, i) => `C:\\textures\\tile_${i}.png`);
    expect(uniqueBasenames(inputs, 5)).toHaveLength(5);
  });

  it('ignores non-string entries', () => {
    expect(uniqueBasenames(['ok.png', null, 42, undefined, 'two.png'], 10)).toEqual([
      'ok.png',
      'two.png',
    ]);
  });

  it('returns [] when input is not an array', () => {
    expect(uniqueBasenames('not-an-array', 10)).toEqual([]);
  });
});

describe('sanitizeMaxReport', () => {
  it('round-trips a healthy report', () => {
    const r = sanitizeMaxReport({
      success: true,
      outputPath: 'C:\\viewmark\\tmp\\abc-123\\out.glb',
      outputFileSize: 1234567,
      objectCount: 12,
      materialCount: 5,
      bitmapTextureCount: 4,
      existingBitmapCount: 3,
      missingTextureCount: 1,
      missingTextures: ['C:\\textures\\maps\\missing.jpg'],
      unsupportedMaterialClasses: ['VRayMtl'],
      textureEmbeddingAttempted: true,
      textureEmbeddingMode: 'attempted-embed',
      embeddingAttempts: [{ key: 'GLTF_Export.embedImages', ok: true, detail: 'set' }],
      warnings: ['minor: legacy material'],
    });

    expect(r.success).toBe(true);
    expect(r.outputFileSize).toBe(1234567);
    expect(r.textureDiagnostics.bitmapTextureCount).toBe(4);
    expect(r.textureDiagnostics.existingBitmapCount).toBe(3);
    expect(r.textureDiagnostics.missingTextureCount).toBe(1);
    expect(r.textureDiagnostics.missingTextureBasenames).toEqual(['missing.jpg']);
    expect(r.textureDiagnostics.unsupportedMaterialClasses).toEqual(['VRayMtl']);
    expect(r.textureDiagnostics.textureEmbeddingAttempted).toBe(true);
    expect(r.textureDiagnostics.textureEmbeddingMode).toBe('attempted-embed');
    expect(r.warnings).toEqual(['minor: legacy material']);
  });

  it('strips host paths even when missingTextureCount is wrong / absent', () => {
    const r = sanitizeMaxReport({
      success: true,
      missingTextures: [
        'C:\\Users\\alice\\OneDrive\\proj\\walls\\brick.tga',
        '\\\\server\\share\\textures\\oak.jpg',
        '/Users/bob/Desktop/foo.png',
      ],
      // explicit count omitted; should fall back to array length
    });
    expect(r.textureDiagnostics.missingTextureCount).toBe(3);
    expect(r.textureDiagnostics.missingTextureBasenames).toEqual([
      'brick.tga',
      'oak.jpg',
      'foo.png',
    ]);
    // No basename retains a separator or drive letter.
    for (const name of r.textureDiagnostics.missingTextureBasenames) {
      expect(name).not.toMatch(/[/\\:]/);
    }
  });

  it('caps missingTextureBasenames at 50 even on pathological input', () => {
    const huge = Array.from({ length: 500 }, (_, i) => `C:\\tex\\img_${i}.png`);
    const r = sanitizeMaxReport({ missingTextures: huge });
    expect(r.textureDiagnostics.missingTextureBasenames.length).toBeLessThanOrEqual(50);
    // Original count is preserved so the dashboard can show "+450 more".
    expect(r.textureDiagnostics.missingTextureCount).toBe(500);
  });

  it('produces a safe baseline for garbage / empty input', () => {
    const r = sanitizeMaxReport({});
    expect(r.success).toBe(false);
    expect(r.textureDiagnostics.bitmapTextureCount).toBe(0);
    expect(r.textureDiagnostics.missingTextureBasenames).toEqual([]);
    expect(r.textureDiagnostics.textureEmbeddingMode).toBe('unknown');
    expect(r.warnings).toEqual([]);
  });

  it('survives a totally non-object payload', () => {
    expect(() => sanitizeMaxReport(null)).not.toThrow();
    expect(() => sanitizeMaxReport('whoops')).not.toThrow();
    expect(() => sanitizeMaxReport(42)).not.toThrow();
  });

  it('truncates oversize warning strings', () => {
    const huge = 'x'.repeat(2000);
    const r = sanitizeMaxReport({ warnings: [huge] });
    expect(r.warnings[0]!.length).toBeLessThanOrEqual(500);
  });
});

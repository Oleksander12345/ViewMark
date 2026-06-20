import { describe, expect, it } from 'vitest';

import {
  MAX_EMBEDDING_ATTEMPTS,
  MAX_EMBEDDING_DETAIL,
  parseMaxReportJson,
  pickEmbeddingAttempts,
  sanitizeMaxReport,
  toBasename,
  uniqueBasenames,
} from '../src/converters/report-parser';

describe('sanitizeMaxReport — split parts', () => {
  it('defaults splitStrategy to off and parts to empty', () => {
    const r = sanitizeMaxReport({ success: true });
    expect(r.splitStrategy).toBe('off');
    expect(r.parts).toEqual([]);
  });

  it('keeps .glb part basenames and strips any path / non-glb entries', () => {
    const r = sanitizeMaxReport({
      success: true,
      splitStrategy: 'merge',
      parts: ['part.000.glb', 'C:\\viewmark\\tmp\\x\\part.001.glb', 'report.json', 42, 'part.000.glb'],
    });
    expect(r.splitStrategy).toBe('merge');
    // path collapsed to basename, non-glb + duplicate dropped.
    expect(r.parts).toEqual(['part.000.glb', 'part.001.glb']);
  });

  it('keeps bounded strategy and batch diagnostics', () => {
    const r = sanitizeMaxReport({
      success: false,
      requestedSplitStrategy: 'off',
      splitStrategy: 'selected',
      strategyReason: 'high_object_count_monolithic_blocked',
      splitBatchNodes: 100,
      sourceObjectCount: 9291,
      failedBatchIndices: [3, 7, -1, 'bad'],
      exporterErrorSignature: 'ATF_OUT_OF_MEMORY',
    });

    expect(r.strategyDiagnostics).toEqual({
      requestedStrategy: 'off',
      effectiveStrategy: 'selected',
      reason: 'high_object_count_monolithic_blocked',
      batchSize: 100,
      sourceObjectCount: 9291,
      failedBatchIndices: [3, 7],
      exporterErrorSignature: 'ATF_OUT_OF_MEMORY',
    });
  });
});

describe('parseMaxReportJson', () => {
  it('parses strict JSON without changing its values', () => {
    expect(parseMaxReportJson('{"outputFileSize":3128,"name":"texture123L.png"}')).toEqual({
      outputFileSize: 3128,
      name: 'texture123L.png',
    });
  });

  it('accepts MAXScript long-number literals', () => {
    expect(parseMaxReportJson('{"outputFileSize":3128L,"counts":[1L,2L]}')).toEqual({
      outputFileSize: 3128,
      counts: [1, 2],
    });
  });

  it('does not alter long-like text inside strings', () => {
    expect(parseMaxReportJson('{"name":"texture123L.png","detail":"size 3128L"}')).toEqual({
      name: 'texture123L.png',
      detail: 'size 3128L',
    });
  });
});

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

  it('preserves embeddingAttempts end-to-end', () => {
    const r = sanitizeMaxReport({
      success: true,
      embeddingAttempts: [
        { key: 'GLTF_Export.embedImages=true', ok: true, detail: 'set' },
        { key: 'GLTF_Export.embedTextures=true', ok: false, detail: '-- Unknown property: "embedTextures"' },
      ],
    });
    expect(r.textureDiagnostics.embeddingAttempts).toHaveLength(2);
    expect(r.textureDiagnostics.embeddingAttempts[0]).toEqual({
      label: 'GLTF_Export.embedImages=true',
      ok: true,
      detail: 'set',
    });
    expect(r.textureDiagnostics.embeddingAttempts[1]!.ok).toBe(false);
  });
});

describe('pickEmbeddingAttempts', () => {
  it('reads MAXScript-shape entries (`key`, `ok`, `detail`)', () => {
    const out = pickEmbeddingAttempts([
      { key: 'GLTF_Export.binary=true', ok: true, detail: 'set' },
    ]);
    expect(out).toEqual([{ label: 'GLTF_Export.binary=true', ok: true, detail: 'set' }]);
  });

  it('also accepts forward-shape entries (`label`, `ok`, `detail`)', () => {
    const out = pickEmbeddingAttempts([
      { label: 'GLTF_Export.binary=true', ok: true, detail: 'set' },
    ]);
    expect(out[0]?.label).toBe('GLTF_Export.binary=true');
  });

  it('strips INI install paths from labels — operator only sees the property', () => {
    const out = pickEmbeddingAttempts([
      {
        key:
          'ini.copyImageFiles=true (C:\\Program Files\\Autodesk\\3ds Max 2027\\plugcfg\\GLTFExporter.ini)',
        ok: true,
        detail: 'set',
      },
    ]);
    expect(out[0]?.label).toBe('ini.copyImageFiles=true');
    expect(JSON.stringify(out)).not.toContain('C:\\');
    expect(JSON.stringify(out)).not.toContain('Program Files');
  });

  it("keeps non-path parenthesised tails as-is (don't over-strip)", () => {
    const out = pickEmbeddingAttempts([
      { key: 'GLTF_Export.embedImages=true (legacy)', ok: false },
    ]);
    expect(out[0]?.label).toBe('GLTF_Export.embedImages=true (legacy)');
  });

  it('caps at MAX_EMBEDDING_ATTEMPTS and trims detail', () => {
    const big = Array.from({ length: 100 }, (_, i) => ({
      key: `attempt_${i}`,
      ok: i % 2 === 0,
      detail: 'x'.repeat(2000),
    }));
    const out = pickEmbeddingAttempts(big);
    expect(out.length).toBe(MAX_EMBEDDING_ATTEMPTS);
    for (const entry of out) {
      expect(entry.detail).toBeDefined();
      expect(entry.detail!.length).toBeLessThanOrEqual(MAX_EMBEDDING_DETAIL);
    }
  });

  it('drops malformed entries instead of throwing', () => {
    expect(() =>
      pickEmbeddingAttempts([
        null,
        undefined,
        'a string',
        { ok: true }, // no label / key
        { key: 12, ok: true }, // wrong type
        { key: '', ok: true }, // empty
        { key: 'good', ok: 'yes' as unknown }, // wrong ok type → ok=false
      ]),
    ).not.toThrow();
    const out = pickEmbeddingAttempts([
      null,
      { ok: true },
      { key: 'good', ok: 'yes' as unknown },
    ]);
    expect(out).toEqual([{ label: 'good', ok: false }]);
  });

  it('omits detail when empty', () => {
    const out = pickEmbeddingAttempts([{ key: 'ok', ok: true, detail: '' }]);
    expect(out[0]).toEqual({ label: 'ok', ok: true });
  });

  it('returns [] for non-array / undefined input', () => {
    expect(pickEmbeddingAttempts(undefined)).toEqual([]);
    expect(pickEmbeddingAttempts({ foo: 1 })).toEqual([]);
    expect(pickEmbeddingAttempts('whoops')).toEqual([]);
  });

  it('never lets full Windows paths reach the output', () => {
    const out = pickEmbeddingAttempts([
      {
        key: 'ini.format=glb (C:\\Program Files\\Autodesk\\3ds Max 2027\\plugcfg\\GLTFExporter.ini)',
        ok: true,
        detail: 'set',
      },
      {
        key: 'g_glTFExporter.exportSettings.copyImageFiles=true',
        ok: false,
        detail:
          '-- Unable to convert: D:\\textures\\missing.jpg to type: BitmapTexture',
      },
    ]);
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('C:\\');
    // detail strings may include host paths from MAXScript exceptions —
    // that's fine since they are explicitly truncated and the operator
    // sees them under an "operator" disclosure anyway, but the LABEL must
    // never carry one.
    expect(out[0]?.label).not.toMatch(/[A-Z]:\\/);
    expect(out[1]?.label).not.toMatch(/[A-Z]:\\/);
  });
});

describe('sanitizeMaxReport — relink stage', () => {
  it('returns null relink for legacy reports (pre-relink MAXScript)', () => {
    const r = sanitizeMaxReport({
      success: true,
      bitmapTextureCount: 5,
      existingBitmapCount: 5,
    });
    expect(r.textureDiagnostics.relink).toBeNull();
  });

  it('reads sibling-field shape (current MAXScript)', () => {
    const r = sanitizeMaxReport({
      success: true,
      missingTextureCountBeforeRelink: 4,
      relinkedTextureCount: 3,
      missingTextureCountAfterRelink: 1,
      relinkedTextureBasenames: ['oak.jpg', 'brick.png'],
      assetSearchRootCount: 2,
    });
    expect(r.textureDiagnostics.relink).toEqual({
      missingTextureCountBeforeRelink: 4,
      relinkedTextureCount: 3,
      missingTextureCountAfterRelink: 1,
      relinkedTextureBasenames: ['oak.jpg', 'brick.png'],
      assetSearchRootCount: 2,
    });
  });

  it('also accepts a nested `relink: { … }` shape (forward-compat)', () => {
    const r = sanitizeMaxReport({
      success: true,
      relink: {
        missingTextureCountBeforeRelink: 2,
        relinkedTextureCount: 2,
        missingTextureCountAfterRelink: 0,
        relinkedTextureBasenames: ['oak.jpg'],
        assetSearchRootCount: 1,
      },
    });
    expect(r.textureDiagnostics.relink?.relinkedTextureCount).toBe(2);
  });

  it('derives missingAfter when MAXScript only wrote `before` + `relinked`', () => {
    const r = sanitizeMaxReport({
      success: true,
      missingTextureCountBeforeRelink: 5,
      relinkedTextureCount: 3,
      // No `missingTextureCountAfterRelink` — fall back to (before - relinked).
      relinkedTextureBasenames: [],
      assetSearchRootCount: 1,
    });
    expect(r.textureDiagnostics.relink?.missingTextureCountAfterRelink).toBe(2);
  });

  it('basenames in relink output are stripped to filename only', () => {
    const r = sanitizeMaxReport({
      success: true,
      relinkedTextureBasenames: [
        'C:\\temp\\extract\\textures\\oak.jpg',
        '/srv/extract/brick.png',
      ],
      relinkedTextureCount: 2,
      missingTextureCountBeforeRelink: 2,
      assetSearchRootCount: 1,
    });
    expect(r.textureDiagnostics.relink?.relinkedTextureBasenames).toEqual([
      'oak.jpg',
      'brick.png',
    ]);
  });
});

describe('sanitizeMaxReport — material normalization', () => {
  it('null when no normalization fields are present', () => {
    const r = sanitizeMaxReport({ success: true });
    expect(r.materialNormalization).toBeNull();
  });

  it('reads sibling-field shape', () => {
    const r = sanitizeMaxReport({
      success: true,
      normalizedMaterialCount: 3,
      normalizedMaterialClasses: ['VRayMtl', 'CoronaMtl'],
      fallbackMaterialRisk: 'medium',
    });
    expect(r.materialNormalization).toEqual({
      normalizedMaterialCount: 3,
      normalizedMaterialClasses: ['VRayMtl', 'CoronaMtl'],
      fallbackMaterialRisk: 'medium',
    });
  });
});

describe('sanitizeMaxReport — per-part stats', () => {
  it('aligns per-part arrays with `parts.length`', () => {
    const r = sanitizeMaxReport({
      success: true,
      parts: ['part.000.glb', 'part.001.glb', 'part.002.glb'],
      partOutputSizes: [100, 200, 300, 999],
      partDurations: [50, 75], // short — padded with 0
    });
    expect(r.parts).toHaveLength(3);
    expect(r.partOutputSizes).toEqual([100, 200, 300]);
    expect(r.partDurations).toEqual([50, 75, 0]);
  });

  it('drops non-numeric/negative slots to 0', () => {
    const r = sanitizeMaxReport({
      success: true,
      parts: ['part.000.glb', 'part.001.glb'],
      partOutputSizes: [100, 'nope'],
      partDurations: [-1, 200],
    });
    expect(r.partOutputSizes).toEqual([100, 0]);
    expect(r.partDurations).toEqual([0, 200]);
  });
});

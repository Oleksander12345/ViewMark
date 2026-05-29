import { describe, expect, it } from 'vitest';

import { pickTextureDiagnostics } from '../src/modules/model-versions/conversion-report.controller';

/**
 * pickTextureDiagnostics is the API-side re-validator for whatever sat
 * on `ProcessingJob.metadata.textureDiagnostics`. The dashboard reads
 * its output verbatim, so a regression here silently empties the
 * Conversion Report.
 */
describe('pickTextureDiagnostics', () => {
  const baseline = {
    bitmapTextureCount: 7,
    existingBitmapCount: 5,
    missingTextureCount: 2,
    missingTextureBasenames: ['oak.jpg', 'brick.tga'],
    unsupportedMaterialClasses: ['VRayMtl'],
    textureEmbeddingAttempted: true,
    textureEmbeddingMode: 'attempted-embed',
    embeddingAttempts: [
      { label: 'GLTF_Export.embedImages=true', ok: true, detail: 'set' },
      { label: 'GLTF_Export.embedTextures=true', ok: false, detail: 'Unknown property' },
    ],
  };

  it('round-trips a healthy payload', () => {
    const r = pickTextureDiagnostics(baseline);
    expect(r).not.toBeNull();
    expect(r!.bitmapTextureCount).toBe(7);
    expect(r!.missingTextureBasenames).toEqual(['oak.jpg', 'brick.tga']);
    expect(r!.textureEmbeddingMode).toBe('attempted-embed');
    expect(r!.embeddingAttempts).toHaveLength(2);
    expect(r!.embeddingAttempts[0]).toEqual({
      label: 'GLTF_Export.embedImages=true',
      ok: true,
      detail: 'set',
    });
  });

  it('returns null when input is missing / non-object', () => {
    expect(pickTextureDiagnostics(null)).toBeNull();
    expect(pickTextureDiagnostics(undefined)).toBeNull();
    expect(pickTextureDiagnostics('whoops')).toBeNull();
    expect(pickTextureDiagnostics([1, 2, 3])).toBeNull();
  });

  it('defaults missing fields to safe values rather than null', () => {
    const r = pickTextureDiagnostics({});
    expect(r).not.toBeNull();
    expect(r!.bitmapTextureCount).toBe(0);
    expect(r!.missingTextureBasenames).toEqual([]);
    expect(r!.embeddingAttempts).toEqual([]);
    expect(r!.textureEmbeddingMode).toBe('unknown');
    expect(r!.textureEmbeddingAttempted).toBe(false);
  });

  it('drops malformed embeddingAttempts entries instead of leaking them', () => {
    const r = pickTextureDiagnostics({
      embeddingAttempts: [
        null,
        { ok: true },                    // no label
        { label: '', ok: true },         // empty label
        { label: 'good', ok: 'yes' },    // wrong ok type → false
        { label: 'fine', ok: true, detail: 'set' },
      ],
    });
    expect(r!.embeddingAttempts).toEqual([
      { label: 'good', ok: false },
      { label: 'fine', ok: true, detail: 'set' },
    ]);
  });

  it('truncates detail to 300 chars at the controller boundary', () => {
    const r = pickTextureDiagnostics({
      embeddingAttempts: [{ label: 'x', ok: false, detail: 'y'.repeat(2000) }],
    });
    expect(r!.embeddingAttempts[0]!.detail!.length).toBeLessThanOrEqual(300);
  });
});

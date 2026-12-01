import { describe, expect, it } from 'vitest';

import { parseAiSummaryText, validateAiSummary } from '../src/response-parser';

const VALID = {
  title: 'Mostly clean scene with one tris hotspot',
  summary:
    'Geometry is within range overall, but one wall mesh accounts for over half the triangles.',
  priority: 'medium' as const,
  recommendations: ['Reduce the hotspot mesh tris', 'Re-export with units in meters'],
  riskAreas: ['Floor placement near origin'],
  clientFriendlySummary:
    'Scene looks good — one heavy object may need optimization before final delivery.',
};

describe('parseAiSummaryText', () => {
  it('parses plain JSON', () => {
    const out = parseAiSummaryText(JSON.stringify(VALID));
    expect(out.priority).toBe('medium');
  });

  it('strips ```json ... ``` fences', () => {
    const fenced = '```json\n' + JSON.stringify(VALID) + '\n```';
    expect(parseAiSummaryText(fenced).title).toBe(VALID.title);
  });

  it('strips bare ``` fences', () => {
    const fenced = '```\n' + JSON.stringify(VALID) + '\n```';
    expect(parseAiSummaryText(fenced).title).toBe(VALID.title);
  });

  it('throws on empty input', () => {
    expect(() => parseAiSummaryText('   ')).toThrow(/empty/i);
  });

  it('throws on invalid JSON', () => {
    expect(() => parseAiSummaryText('not json {')).toThrow(/not valid JSON/i);
  });
});

describe('validateAiSummary', () => {
  it('rejects unknown priority enum values', () => {
    expect(() => validateAiSummary({ ...VALID, priority: 'urgent' })).toThrow(/priority/);
  });

  it('rejects missing fields', () => {
    const { title: _drop, ...rest } = VALID;
    void _drop;
    expect(() => validateAiSummary(rest)).toThrow(/title/);
  });

  it('caps recommendations/riskAreas to 6', () => {
    const big = {
      ...VALID,
      // 6 OK so the inner zod max(8) doesn't fail — but parser still caps at 6.
      recommendations: ['a', 'b', 'c', 'd', 'e', 'f'],
      riskAreas: ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'],
    };
    const out = validateAiSummary(big);
    expect(out.recommendations).toHaveLength(6);
    expect(out.riskAreas).toHaveLength(6);
  });

  it('trims whitespace', () => {
    const out = validateAiSummary({
      ...VALID,
      title: '   padded title   ',
      recommendations: ['  spacey rec  '],
    });
    expect(out.title).toBe('padded title');
    expect(out.recommendations[0]).toBe('spacey rec');
  });
});

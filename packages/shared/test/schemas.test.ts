import { describe, expect, it } from 'vitest';

import { createCommentSchema, createProjectSchema, createShareLinkSchema } from '../src';

describe('createCommentSchema', () => {
  it('accepts a valid 3D-anchored comment', () => {
    const parsed = createCommentSchema.parse({
      body: 'Move this lamp',
      authorName: 'Anna',
      meshName: 'Lamp_01',
      position: { x: 1.2, y: 0.5, z: -3.4 },
      normal: { x: 0, y: 1, z: 0 },
      camera: {
        position: { x: 5, y: 5, z: 5 },
        target: { x: 0, y: 0, z: 0 },
      },
    });
    expect(parsed.position).toEqual({ x: 1.2, y: 0.5, z: -3.4 });
  });

  it('rejects NaN / Infinity in coordinates', () => {
    const r = createCommentSchema.safeParse({
      body: 'broken',
      position: { x: Number.NaN, y: 0, z: 0 },
    });
    expect(r.success).toBe(false);
  });

  it('rejects empty body', () => {
    const r = createCommentSchema.safeParse({
      body: '',
      position: { x: 0, y: 0, z: 0 },
    });
    expect(r.success).toBe(false);
  });
});

describe('createProjectSchema', () => {
  it('requires a non-empty name', () => {
    expect(createProjectSchema.safeParse({ name: '' }).success).toBe(false);
    expect(createProjectSchema.safeParse({ name: 'Apt 12' }).success).toBe(true);
  });
});

describe('createShareLinkSchema', () => {
  it('defaults allowComments to true', () => {
    const parsed = createShareLinkSchema.parse({});
    expect(parsed.allowComments).toBe(true);
  });
});

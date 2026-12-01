import { afterEach, describe, expect, it, vi } from 'vitest';

import { api } from '../src/lib/api';

describe('paginated API client calls', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('fetches model versions through the paginated endpoint', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ items: [], page: { limit: 20, offset: 0, hasMore: false } }),
    } as Response);

    const result = await api.listModelVersionsPage('p1', { limit: 20, offset: 0 });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/projects/p1/model-versions/page?limit=20&offset=0',
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(result.items).toEqual([]);
    expect(result.page.hasMore).toBe(false);
  });

  it('fetches scene issues through the paginated endpoint', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ items: [], page: { limit: 50, offset: 0, hasMore: false } }),
    } as Response);

    const result = await api.listSceneIssuesPage('mv1', { limit: 50, offset: 0 });

    expect(fetchSpy).toHaveBeenCalledWith(
      '/api/model-versions/mv1/issues/page?limit=50&offset=0',
      expect.objectContaining({ credentials: 'include' }),
    );
    expect(result.items).toEqual([]);
    expect(result.page.limit).toBe(50);
  });
});

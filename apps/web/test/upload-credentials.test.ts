import { afterEach, expect, it, vi } from 'vitest';

import { api } from '../src/lib/api';

afterEach(() => vi.unstubAllGlobals());

it.each([
  { url: 'http://localhost:4000/local-upload/model.glb', credentials: 'include' },
  { url: 'https://bucket.example.invalid/model.glb' },
])('sets XHR credentials only for a local proxy instruction ($url)', async (upload) => {
  const send = vi.fn();
  class UploadRequest {
    withCredentials = false;
    status = 200;
    upload = {};
    open = vi.fn();
    setRequestHeader = vi.fn();
    onload?: () => void;

    send(file: File) {
      send(file, this.withCredentials);
      this.onload?.();
    }
  }
  vi.stubGlobal('XMLHttpRequest', UploadRequest);
  const fetchMock = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json({ upload: { ...upload, method: 'PUT' }, modelVersion: { id: 'v1' } }),
    )
    .mockResolvedValueOnce(Response.json({ id: 'v1', status: 'QUEUED' }));
  vi.stubGlobal('fetch', fetchMock);

  const file = new File(['data'], 'model.glb', { type: 'model/gltf-binary' });
  await expect(api.uploadModelVersionDirect('project', file)).resolves.toEqual({
    id: 'v1',
    status: 'QUEUED',
  });
  expect(send).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledWith(file, 'credentials' in upload);
  expect(fetchMock).toHaveBeenCalledTimes(2);
});

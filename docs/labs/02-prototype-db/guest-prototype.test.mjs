import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, test } from 'node:test';
import { createGuestPrototype } from './guest-prototype.mjs';

const server = createGuestPrototype();
let baseUrl;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = `http://127.0.0.1:${server.address().port}/share-links`;
});

after(() => new Promise((resolve, reject) => {
  server.close((error) => (error ? reject(error) : resolve()));
}));

test('a guest sees exactly one expected issue at its original coordinates', async () => {
  const response = await fetch(`${baseUrl}/fixture-ready`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const payload = await response.json();
  assert.equal(payload.modelVersion.id, 'fixture-version-1');
  assert.equal(payload.allowComments, false);
  assert.deepEqual(payload.comments, []);
  assert.equal(payload.issueCount, 1);
  assert.deepEqual(payload.issues.map(({ id, type, position }) => ({ id, type, position })), [
    {
      id: 'fixture-issue-1',
      type: 'scene.geometry.below-floor',
      position: { x: 1, y: -1, z: 2 },
    },
  ]);
});

for (const [share, expected] of [
  ['fixture-expired', 403],
  ['fixture-revoked', 404],
  ['fixture-pending', 404],
  ['fixture-missing', 404],
]) {
  test(`${share} returns ${expected} without exposing issue data`, async () => {
    const response = await fetch(`${baseUrl}/${share}`);
    assert.equal(response.status, expected);
    assert.deepEqual(await response.json(), { statusCode: expected });
  });
}

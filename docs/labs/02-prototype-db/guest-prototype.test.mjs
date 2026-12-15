import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { after, before, test } from 'node:test';
import { createGuestPrototype } from './guest-prototype.mjs';

const fixture = readFileSync(new URL('./process-id-fixture.glb', import.meta.url));
const server = createGuestPrototype();
let baseUrl;

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  baseUrl = 'http://127.0.0.1:' + server.address().port;
});

after(
  () =>
    new Promise((resolve, reject) => {
      server.close((error) => (error ? reject(error) : resolve()));
    }),
);

async function request(path, expected, { method = 'GET', cookie, json, bytes, headers } = {}) {
  const response = await fetch(baseUrl + path, {
    method,
    headers: {
      ...headers,
      ...(cookie && { cookie }),
      ...(json !== undefined && { 'content-type': 'application/json' }),
    },
    body: json === undefined ? bytes : JSON.stringify(json),
  });
  assert.equal(response.status, expected, method + ' ' + path);
  return response;
}

function sessionCookie(response) {
  const setCookie = response.headers.get('set-cookie');
  assert.match(setCookie, /^vm_session=.+; Path=\/; HttpOnly; SameSite=Lax$/);
  return setCookie.split(';')[0];
}

async function register(name) {
  const credentials = { email: name + '@example.test', password: 'fixture-password' };
  const response = await request('/auth/register', 201, { method: 'POST', json: credentials });
  return { credentials, cookie: sessionCookie(response), account: await response.json() };
}

async function projectFor(cookie) {
  const response = await request('/projects', 201, {
    method: 'POST',
    cookie,
    json: { name: 'Fixture lab project' },
  });
  return response.json();
}

async function reserve(project, cookie, size = fixture.length) {
  const prefix = '/projects/' + project.id + '/model-versions';
  const response = await request(prefix + '/init', 201, {
    method: 'POST',
    cookie,
    json: { fileName: 'fixed.glb', size, contentType: 'model/gltf-binary' },
  });
  const { modelVersion, upload } = await response.json();
  assert.equal(modelVersion.status, 'UPLOADING');
  assert.equal(modelVersion.sourceFormat, 'GLB');
  assert.equal(upload.method, 'PUT');
  assert.equal(upload.credentials, 'include');
  return {
    modelVersion,
    upload,
    complete: prefix + '/' + modelVersion.id + '/complete',
    status: '/model-versions/' + modelVersion.id + '/status',
  };
}

async function shareFor(project, cookie, settings = {}) {
  const response = await request('/projects/' + project.id + '/share-links', 201, {
    method: 'POST',
    cookie,
    json: settings,
  });
  const link = await response.json();
  return { ...link, path: '/share-links/' + link.shareId };
}

async function sendCurrentUpload(reservation, cookie, bytes = fixture) {
  return request(reservation.upload.url, 200, {
    method: reservation.upload.method,
    headers: reservation.upload.headers,
    cookie,
    bytes,
  });
}

async function completeModel(reservation, cookie, expected = 'READY') {
  const first = await request(reservation.complete, 201, { method: 'POST', cookie });
  assert.equal((await first.json()).status, 'QUEUED');
  const replay = await request(reservation.complete, 201, { method: 'POST', cookie });
  assert.ok(['QUEUED', 'OPTIMIZING', expected].includes((await replay.json()).status));
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await request(reservation.status, 200, { cookie });
    const state = await response.json();
    if (state.status === 'READY' || state.status === 'FAILED') {
      assert.equal(state.status, expected);
      const replayWhenDone = await request(reservation.complete, 201, { method: 'POST', cookie });
      assert.equal((await replayWhenDone.json()).status, expected);
      return state;
    }
    assert.ok(['QUEUED', 'OPTIMIZING'].includes(state.status));
    await delay(15);
  }
  assert.fail('The simulated processing did not finish.');
}

test('a guest sees exactly one expected issue at its original coordinates', async () => {
  const response = await request('/share-links/fixture-ready', 200);
  assert.equal(response.headers.get('cache-control'), 'private, no-store');
  const payload = await response.json();
  assert.equal(payload.modelVersion.id, 'fixture-version-1');
  assert.equal(payload.allowComments, false);
  assert.deepEqual(payload.comments, []);
  assert.equal(payload.issueCount, 1);
  assert.deepEqual(
    payload.issues.map(({ id, type, position }) => ({ id, type, position })),
    [
      {
        id: 'fixture-issue-1',
        type: 'scene.geometry.below-floor',
        position: { x: 1, y: -1, z: 2 },
      },
    ],
  );
  const issues = await request('/share-links/fixture-ready/issues?pageSize=1', 200);
  assert.deepEqual((await issues.json()).issues, payload.issues);
});

for (const [share, expected] of [
  ['fixture-expired', 403],
  ['fixture-revoked', 404],
  ['fixture-pending', 404],
  ['fixture-missing', 404],
]) {
  test(share + ' returns ' + expected + ' without exposing issue data', async () => {
    for (const suffix of ['', '/issues', '/assets/fixture-version-1/model.glb']) {
      const response = await request('/share-links/' + share + suffix, expected);
      assert.deepEqual(await response.json(), { statusCode: expected });
    }
  });
}

test('register, log in, create a project, process GLB, share, comment and reply without a database', async () => {
  const signup = await register('workflow');
  assert.equal(signup.account.user.email, signup.credentials.email);
  assert.equal(signup.account.workspaces[0].role, 'OWNER');
  assert.equal(signup.account.activeWorkspaceId, signup.account.workspaces[0].id);
  const loggedOut = await request('/auth/logout', 204, { method: 'POST', cookie: signup.cookie });
  assert.match(loggedOut.headers.get('set-cookie'), /Max-Age=0/);
  await request('/auth/me', 401, { cookie: signup.cookie });
  const login = await request('/auth/login', 200, { method: 'POST', json: signup.credentials });
  const cookie = sessionCookie(login);
  const me = await request('/auth/me', 200, { cookie });
  assert.deepEqual(await me.json(), signup.account);

  const project = await projectFor(cookie);
  assert.equal(project.workspaceId, signup.account.activeWorkspaceId);
  const list = await request('/projects', 200, { cookie });
  assert.deepEqual(await list.json(), [project]);
  const link = await shareFor(project, cookie);
  await request(link.path, 404);
  const first = await reserve(project, cookie);
  const saved = await sendCurrentUpload(first, cookie);
  assert.equal((await saved.json()).size, fixture.length);
  assert.equal((await completeModel(first, cookie)).errorMessage, null);

  const guest = await request(link.path, 200);
  const scene = await guest.json();
  assert.equal(scene.modelVersion.id, first.modelVersion.id);
  assert.deepEqual(scene.comments, []);
  const asset = await request(scene.modelVersion.modelUrl, 200);
  assert.equal(asset.headers.get('content-type'), 'model/gltf-binary');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), fixture);

  const guestComments = link.path + '/comments';
  const commentPath = guestComments + '?modelVersionId=' + first.modelVersion.id;
  const input = {
    body: 'Please review this surface.',
    authorName: 'Reviewer',
    position: { x: 1, y: 2, z: 3 },
  };
  await request(guestComments, 400, { method: 'POST', json: input });
  const created = await request(commentPath, 201, { method: 'POST', json: input });
  const comment = await created.json();
  assert.equal(comment.authorUserId, null);
  assert.deepEqual(comment.position, input.position);
  const replyPath = guestComments + '/' + comment.id + '/replies';
  const answered = await request(replyPath, 201, { method: 'POST', json: { body: 'Reviewed.' } });
  const reply = await answered.json();
  const readBack = await request(commentPath, 200);
  assert.deepEqual(await readBack.json(), [{ ...comment, replies: [reply] }]);
  const readOnly = await shareFor(project, cookie, { allowComments: false });
  const viewOnly = await request(readOnly.path, 200);
  assert.deepEqual((await viewOnly.json()).comments, []);
  await request(readOnly.path + '/comments', 403);

  const second = await reserve(project, cookie);
  await sendCurrentUpload(second, cookie);
  await completeModel(second, cookie);
  const fresh = await request(link.path, 200);
  const newScene = await fresh.json();
  assert.equal(newScene.modelVersion.id, second.modelVersion.id);
  assert.deepEqual(newScene.comments, []);
  await request(commentPath, 409, { method: 'POST', json: input });
  await request(replyPath, 404, { method: 'POST', json: { body: 'Old reply.' } });
  await request(scene.modelVersion.modelUrl, 404);
  const historical = await request('/model-versions/' + first.modelVersion.id + '/comments', 200, {
    cookie,
  });
  assert.deepEqual(await historical.json(), [{ ...comment, replies: [reply] }]);

  await request('/projects/' + project.id + '/share-links/' + link.shareId + '/revoke', 204, {
    method: 'PATCH',
    cookie,
  });
  await request(link.path, 404);
  await request(newScene.modelVersion.modelUrl, 404);
  const expired = await shareFor(project, cookie, { expiresAt: '2000-01-01T00:00:00Z' });
  await request(expired.path, 403);
});

test('reject invalid credentials and isolate owner actions to their workspace', async () => {
  const owner = await register('owner');
  const other = await register('other-workspace');
  const project = await projectFor(owner.cookie);
  await request('/auth/register', 409, { method: 'POST', json: owner.credentials });
  await request('/auth/login', 401, {
    method: 'POST',
    json: { ...owner.credentials, password: 'incorrect' },
  });
  await request('/projects', 401, { method: 'POST', json: { name: 'Anonymous' } });
  await request('/projects/' + project.id, 404, { cookie: other.cookie });
  const pending = await reserve(project, owner.cookie);
  await request(pending.upload.url, 403, { method: 'PUT', cookie: other.cookie, bytes: fixture });
});

test('require matching upload bytes and keep a failed model unavailable to guests', async () => {
  const { cookie } = await register('upload-errors');
  const project = await projectFor(cookie);
  const link = await shareFor(project, cookie);
  const pending = await reserve(project, cookie);
  await request(pending.complete, 400, { method: 'POST', cookie });
  await request(pending.upload.url, 413, {
    method: 'PUT',
    cookie,
    bytes: Buffer.alloc(fixture.length + 1),
  });
  await sendCurrentUpload(pending, cookie, fixture.subarray(0, -1));
  await request(pending.complete, 400, { method: 'POST', cookie });
  await sendCurrentUpload(pending, cookie, Buffer.alloc(fixture.length));
  const failed = await completeModel(pending, cookie, 'FAILED');
  assert.equal(failed.errorMessage, 'Fixture processing failed');
  await request(link.path, 404);
});

test('processing completes without anyone polling the model status', async () => {
  const { cookie } = await register('unpolled-processing');
  const project = await projectFor(cookie);
  const link = await shareFor(project, cookie);
  const upload = await reserve(project, cookie);
  await sendCurrentUpload(upload, cookie);
  await request(upload.complete, 201, { method: 'POST', cookie });
  for (let attempt = 0; attempt < 40; attempt++) {
    const response = await fetch(baseUrl + link.path);
    if (response.status === 200) {
      assert.equal((await response.json()).modelVersion.id, upload.modelVersion.id);
      return;
    }
    assert.equal(response.status, 404);
    await delay(15);
  }
  assert.fail('The guest never received the newly active model.');
});

import { createServer } from 'node:http';

const headers = {
  'cache-control': 'private, no-store',
  'content-type': 'application/json; charset=utf-8',
};

const issue = {
  id: 'fixture-issue-1',
  type: 'scene.geometry.below-floor',
  severity: 'WARNING',
  title: 'Fixture issue',
  description: 'One issue in the fixture model.',
  meshName: 'fixture-mesh',
  position: { x: 1, y: -1, z: 2 },
};

export function createGuestPrototype() {
  return createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const route = /^\/share-links\/(fixture-ready|fixture-revoked|fixture-expired|fixture-pending)$/.exec(path);

    if (request.method !== 'GET' || !route) {
      response.writeHead(404, headers).end(JSON.stringify({ statusCode: 404 }));
      return;
    }

    const shareId = route[1];
    if (shareId !== 'fixture-ready') {
      const statusCode = shareId === 'fixture-expired' ? 403 : 404;
      response.writeHead(statusCode, headers).end(JSON.stringify({ statusCode }));
      return;
    }

    response.writeHead(200, headers).end(JSON.stringify({
      shareId,
      projectName: 'Fixture project',
      allowComments: false,
      modelVersion: { id: 'fixture-version-1', version: 1, sourceFormat: 'GLB' },
      comments: [],
      issues: [issue],
      issueCount: 1,
    }));
  });
}

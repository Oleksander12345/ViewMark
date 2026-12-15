import { randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const modelFixture = readFileSync(new URL('./process-id-fixture.glb', import.meta.url));
const maxUploadBytes = 64 * 1024;
const jsonLimit = 16 * 1024;
const cookieName = 'vm_session';
const issue = {
  id: 'fixture-issue-1',
  type: 'scene.geometry.below-floor',
  severity: 'WARNING',
  title: 'Fixture issue',
  description: 'One issue in the fixture model.',
  meshName: 'fixture-mesh',
  position: { x: 1, y: -1, z: 2 },
};

class HttpError extends Error {
  constructor(status) {
    super(String(status));
    this.status = status;
  }
}

function requireValue(condition, status = 400) {
  if (!condition) throw new HttpError(status);
}

function text(value, limit, min = 1) {
  return typeof value === 'string' && value.length >= min && value.length <= limit;
}

function validEmail(value) {
  return text(value, 254) && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

function vec3(value) {
  return value && ['x', 'y', 'z'].every((key) => Number.isFinite(value[key]));
}

function readBody(request, limit) {
  requireValue(!(Number(request.headers['content-length']) > limit), 413);
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    request.on('data', (chunk) => {
      length += chunk.length;
      if (length > limit) {
        chunks.length = 0;
        reject(new HttpError(413));
        return;
      }
      chunks.push(chunk);
    });
    request.once('end', () => {
      if (length <= limit) resolve(Buffer.concat(chunks, length));
    });
    request.once('aborted', () => reject(new HttpError(400)));
    request.once('error', reject);
  });
}

async function readJson(request) {
  const bytes = await readBody(request, jsonLimit);
  try {
    const body = JSON.parse(bytes.toString('utf8'));
    requireValue(body && typeof body === 'object' && !Array.isArray(body));
    return body;
  } catch {
    throw new HttpError(400);
  }
}

function result(body, status = 200, headers) {
  return { body, status, headers };
}

function now() {
  return new Date().toISOString();
}

function forVersion(version) {
  return { status: version.status, errorMessage: version.errorMessage };
}

export function createGuestPrototype() {
  const accounts = new Map();
  const sessions = new Map();
  const projects = new Map([
    [
      'fixture-project',
      { id: 'fixture-project', name: 'Fixture project', activeModelVersionId: 'fixture-version-1' },
    ],
    ['fixture-pending-project', { id: 'fixture-pending-project', activeModelVersionId: null }],
  ]);
  const versions = new Map([
    [
      'fixture-version-1',
      { id: 'fixture-version-1', status: 'READY', version: 1, sourceFormat: 'GLB' },
    ],
  ]);
  const uploadKeys = new Map();
  const comments = new Map();
  const links = new Map(
    ['ready', 'revoked', 'expired', 'pending'].map((state) => [
      'fixture-' + state,
      {
        shareId: 'fixture-' + state,
        projectId: state === 'pending' ? 'fixture-pending-project' : 'fixture-project',
        allowComments: false,
        expiresAt: state === 'expired' ? '2000-01-01T00:00:00.000Z' : null,
        revokedAt: state === 'revoked' ? '2000-01-01T00:00:00.000Z' : null,
      },
    ]),
  );

  function sessionId(request) {
    return request.headers.cookie
      ?.split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(cookieName + '='))
      ?.slice(cookieName.length + 1);
  }

  function newSession(account, status) {
    const id = randomUUID();
    sessions.set(id, account);
    return result(account.payload, status, {
      'set-cookie': cookieName + '=' + id + '; Path=/; HttpOnly; SameSite=Lax',
    });
  }

  function owner(request) {
    const account = sessions.get(sessionId(request));
    requireValue(account, 401);
    return account.payload.activeWorkspaceId;
  }

  function ownedProject(request, id) {
    const workspaceId = owner(request);
    const project = projects.get(id);
    requireValue(project?.workspaceId === workspaceId, 404);
    return project;
  }

  function ownedVersion(request, id) {
    owner(request);
    const version = versions.get(id);
    requireValue(version, 404);
    ownedProject(request, version.projectId);
    return version;
  }

  function readyShare(shareId) {
    const link = links.get(shareId);
    requireValue(link && !link.revokedAt, 404);
    requireValue(!link.expiresAt || Date.parse(link.expiresAt) > Date.now(), 403);
    const project = projects.get(link.projectId);
    const version = versions.get(project.activeModelVersionId);
    requireValue(version?.status === 'READY', 404);
    return { link, project, version };
  }

  function publicComments(shareId, requestedVersion, requireVersion = false) {
    const { link, version } = readyShare(shareId);
    requireValue(link.allowComments, 403);
    if (requireVersion || requestedVersion != null) {
      requireValue(requestedVersion);
      requireValue(requestedVersion === version.id, 409);
    }
    return comments.get(version.id);
  }

  function uploadKey(projectId, versionId) {
    return 'projects/' + projectId + '/versions/' + versionId + '/original.glb';
  }

  function scheduleProcessing(version) {
    setTimeout(() => {
      version.status = 'OPTIMIZING';
      version.updatedAt = now();
      setTimeout(() => {
        version.status = version.fixtureMatches ? 'READY' : 'FAILED';
        version.errorMessage = version.fixtureMatches ? null : 'Fixture processing failed';
        version.updatedAt = now();
        if (version.status === 'READY') {
          const project = projects.get(version.projectId);
          project.activeModelVersionId = version.id;
          project.updatedAt = version.updatedAt;
        }
      }, 40).unref();
    }, 40).unref();
  }

  function modelDto(version) {
    const { uploadedSize, fixtureMatches, ...dto } = version;
    return dto;
  }

  const routes = [];
  function route(method, pattern, handler) {
    routes.push({ method, pattern, handler });
  }

  route('POST', /^\/auth\/register$/, async (request) => {
    const { email, password, name, workspaceName } = await readJson(request);
    requireValue(validEmail(email));
    requireValue(text(password, 200, 8));
    requireValue(name === undefined || text(name, 120));
    requireValue(workspaceName === undefined || text(workspaceName, 120));
    const canonicalEmail = email.trim().toLowerCase();
    requireValue(!accounts.has(canonicalEmail), 409);
    const user = {
      id: randomUUID(),
      email: canonicalEmail,
      name: name?.trim() || null,
      createdAt: now(),
    };
    const workspace = {
      id: randomUUID(),
      name: workspaceName?.trim() || name?.trim() || 'Demo workspace',
      slug: 'demo-' + user.id,
      role: 'OWNER',
    };
    const salt = randomUUID();
    const account = {
      payload: { user, workspaces: [workspace], activeWorkspaceId: workspace.id },
      salt,
      digest: scryptSync(password, salt, 32),
    };
    accounts.set(canonicalEmail, account);
    return newSession(account, 201);
  });

  route('POST', /^\/auth\/login$/, async (request) => {
    const { email, password } = await readJson(request);
    requireValue(validEmail(email) && text(password, 200));
    const account = accounts.get(email.trim().toLowerCase());
    requireValue(
      account && timingSafeEqual(account.digest, scryptSync(password, account.salt, 32)),
      401,
    );
    return newSession(account, 200);
  });

  route('GET', /^\/auth\/me$/, (request) => {
    owner(request);
    return result(sessions.get(sessionId(request)).payload);
  });

  route('POST', /^\/auth\/logout$/, (request) => {
    sessions.delete(sessionId(request));
    return result(null, 204, {
      'set-cookie': cookieName + '=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0',
    });
  });

  route('POST', /^\/projects$/, async (request) => {
    const workspaceId = owner(request);
    const { name, description } = await readJson(request);
    requireValue(text(name, 120));
    requireValue(description == null || text(description, 2000, 0));
    const time = now();
    const project = {
      id: randomUUID(),
      workspaceId,
      name,
      description: description ?? null,
      activeModelVersionId: null,
      createdAt: time,
      updatedAt: time,
    };
    projects.set(project.id, project);
    return result(project, 201);
  });

  route('GET', /^\/projects$/, (request) => {
    const workspaceId = owner(request);
    return result(
      [...projects.values()].filter((project) => project.workspaceId === workspaceId).reverse(),
    );
  });

  route('GET', /^\/projects\/([\w-]+)$/, (request, [projectId]) =>
    result(ownedProject(request, projectId)),
  );

  route('POST', /^\/projects\/([\w-]+)\/model-versions\/init$/, async (request, [projectId]) => {
    ownedProject(request, projectId);
    const { fileName, size, contentType } = await readJson(request);
    requireValue(text(fileName, 260) && /\.glb$/i.test(fileName));
    requireValue(Number.isInteger(size) && size > 0 && size <= maxUploadBytes);
    requireValue(contentType === undefined || text(contentType, 255));
    const time = now();
    const version = {
      id: randomUUID(),
      projectId,
      version: 1 + [...versions.values()].filter((v) => v.projectId === projectId).length,
      status: 'UPLOADING',
      sourceFormat: 'GLB',
      originalFileName: fileName,
      originalSize: size,
      errorMessage: null,
      conversionProvider: null,
      conversionStartedAt: null,
      conversionFinishedAt: null,
      createdAt: time,
      updatedAt: time,
      uploadedSize: null,
      fixtureMatches: false,
    };
    const key = uploadKey(projectId, version.id);
    versions.set(version.id, version);
    uploadKeys.set(key, version.id);
    comments.set(version.id, []);
    return result(
      {
        modelVersion: modelDto(version),
        upload: {
          url: '/local-upload/' + key,
          method: 'PUT',
          headers: { 'content-type': contentType ?? 'application/octet-stream' },
          credentials: 'include',
        },
      },
      201,
    );
  });

  route(
    'PUT',
    /^\/local-upload\/(projects\/[\w-]+\/versions\/[\w-]+\/original\.glb)$/,
    async (request, [key]) => {
      const workspaceId = owner(request);
      const version = versions.get(uploadKeys.get(key));
      requireValue(
        version?.status === 'UPLOADING' &&
          projects.get(version.projectId).workspaceId === workspaceId,
        403,
      );
      const bytes = await readBody(request, version.originalSize);
      requireValue(version.status === 'UPLOADING', 403);
      version.uploadedSize = bytes.length;
      version.fixtureMatches = bytes.equals(modelFixture);
      return result({ ok: true, key, size: bytes.length });
    },
  );

  route(
    'POST',
    /^\/projects\/([\w-]+)\/model-versions\/([\w-]+)\/complete$/,
    (request, [projectId, versionId]) => {
      ownedProject(request, projectId);
      const version = versions.get(versionId);
      requireValue(version?.projectId === projectId, 404);
      if (version.status === 'UPLOADING') {
        requireValue(version.uploadedSize === version.originalSize);
        version.status = 'QUEUED';
        version.updatedAt = now();
        scheduleProcessing(version);
      }
      return result(modelDto(version), 201);
    },
  );

  route('GET', /^\/model-versions\/([\w-]+)\/status$/, (request, [id]) =>
    result(forVersion(ownedVersion(request, id))),
  );

  route('GET', /^\/model-versions\/([\w-]+)$/, (request, [id]) =>
    result(modelDto(ownedVersion(request, id))),
  );

  route('POST', /^\/projects\/([\w-]+)\/share-links$/, async (request, [projectId]) => {
    ownedProject(request, projectId);
    const { allowComments = true, expiresAt = null } = await readJson(request);
    requireValue(typeof allowComments === 'boolean');
    requireValue(
      expiresAt === null || (typeof expiresAt === 'string' && !Number.isNaN(Date.parse(expiresAt))),
    );
    const link = {
      id: randomUUID(),
      projectId,
      shareId: randomUUID(),
      allowComments,
      expiresAt: expiresAt === null ? null : new Date(expiresAt).toISOString(),
      createdAt: now(),
      revokedAt: null,
    };
    links.set(link.shareId, link);
    return result(link, 201);
  });

  route('GET', /^\/projects\/([\w-]+)\/share-links$/, (request, [projectId]) => {
    ownedProject(request, projectId);
    return result([...links.values()].filter((link) => link.projectId === projectId).reverse());
  });

  route(
    'PATCH',
    /^\/projects\/([\w-]+)\/share-links\/([\w-]+)\/revoke$/,
    (request, [projectId, shareId]) => {
      ownedProject(request, projectId);
      const link = links.get(shareId);
      requireValue(link?.projectId === projectId, 404);
      link.revokedAt ??= now();
      return result(null, 204);
    },
  );

  route('GET', /^\/share-links\/([\w-]+)$/, (_request, [shareId]) => {
    const { link, project, version } = readyShare(shareId);
    return result({
      shareId,
      projectName: project.name,
      allowComments: link.allowComments,
      modelVersion: {
        id: version.id,
        version: version.version,
        sourceFormat: version.sourceFormat,
        modelUrl: '/share-links/' + shareId + '/assets/' + version.id + '/model.glb',
        viewerAsset: null,
      },
      comments: link.allowComments ? comments.get(version.id) : [],
      issues: [issue],
      issueCount: 1,
    });
  });

  route(
    'GET',
    /^\/share-links\/([\w-]+)\/assets\/([\w-]+)\/model\.glb$/,
    (_request, [shareId, id]) => {
      requireValue(readyShare(shareId).version.id === id, 404);
      return result(modelFixture, 200, {
        'content-type': 'model/gltf-binary',
        'x-content-type-options': 'nosniff',
      });
    },
  );

  route('GET', /^\/model-versions\/([\w-]+)\/comments$/, (request, [id]) => {
    const version = ownedVersion(request, id);
    return result(comments.get(version.id));
  });

  route('GET', /^\/share-links\/([\w-]+)\/issues$/, (_request, [shareId], url) => {
    readyShare(shareId);
    const page = url.searchParams.get('page') ?? '1';
    const pageSize = url.searchParams.get('pageSize') ?? '100';
    requireValue(/^-?\d+$/.test(page) && /^-?\d+$/.test(pageSize));
    const pageNumber = Math.max(1, Number(page));
    const size = Math.max(1, Math.min(500, Number(pageSize)));
    requireValue(Number.isSafeInteger(pageNumber));
    return result({
      shareId,
      total: 1,
      page: pageNumber,
      pageSize: size,
      totalPages: 1,
      issues: pageNumber === 1 ? [issue] : [],
    });
  });

  route('GET', /^\/share-links\/([\w-]+)\/comments$/, (_request, [shareId], url) =>
    result(publicComments(shareId, url.searchParams.get('modelVersionId'))),
  );

  route('POST', /^\/share-links\/([\w-]+)\/comments$/, async (request, [shareId], url) => {
    const {
      body,
      authorName = null,
      meshName = null,
      position,
      normal = null,
      camera = null,
    } = await readJson(request);
    requireValue(text(body, 4000) && vec3(position));
    requireValue(authorName === null || text(authorName, 120));
    requireValue(meshName === null || text(meshName, 200, 0));
    requireValue(normal === null || vec3(normal));
    requireValue(
      camera === null ||
        (vec3(camera.position) &&
          vec3(camera.target) &&
          (camera.fov === undefined || Number.isFinite(camera.fov))),
    );
    const list = publicComments(shareId, url.searchParams.get('modelVersionId'), true);
    const time = now();
    const comment = {
      id: randomUUID(),
      modelVersionId: url.searchParams.get('modelVersionId'),
      authorUserId: null,
      authorName,
      body,
      meshName,
      position,
      normal,
      camera,
      resolved: false,
      resolvedAt: null,
      createdAt: time,
      updatedAt: time,
      replies: [],
    };
    list.push(comment);
    return result(comment, 201);
  });

  route(
    'POST',
    /^\/share-links\/([\w-]+)\/comments\/([\w-]+)\/replies$/,
    async (request, [shareId, commentId]) => {
      const { body, authorName = null } = await readJson(request);
      requireValue(text(body, 4000) && (authorName === null || text(authorName, 120)));
      const comment = publicComments(shareId).find(({ id }) => id === commentId);
      requireValue(comment, 404);
      const time = now();
      const reply = {
        id: randomUUID(),
        commentId,
        authorUserId: null,
        authorName,
        body,
        createdAt: time,
        updatedAt: time,
      };
      comment.replies.push(reply);
      return result(reply, 201);
    },
  );

  return createServer({ requestTimeout: 10_000 }, async (request, response) => {
    let output;
    try {
      const url = new URL(request.url, 'http://localhost');
      const matched = routes.find(
        ({ method, pattern }) => method === request.method && pattern.test(url.pathname),
      );
      requireValue(matched, 404);
      const { pattern, handler } = matched;
      output = await handler(request, pattern.exec(url.pathname).slice(1), url);
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500;
      output = result({ statusCode: status }, status);
    }
    const { status, body, headers } = output;
    response.writeHead(status, {
      'cache-control': 'private, no-store',
      'content-type': 'application/json; charset=utf-8',
      ...headers,
    });
    response.end(status === 204 ? undefined : Buffer.isBuffer(body) ? body : JSON.stringify(body));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createGuestPrototype();
  server.listen(0, '127.0.0.1', () => {
    console.log('ViewMark Lab 2 prototype: http://127.0.0.1:' + server.address().port);
  });
}

#!/usr/bin/env node

import { createReadStream, statSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';

const DEFAULT_API_URL = 'http://localhost:4000';
const DEFAULT_EMAIL = 'dev@viewmark.local';
const DEFAULT_PASSWORD = 'viewmark-dev';
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const POLL_MS = 5000;

function usage() {
  console.error(`Usage:
  node scripts/smoke-zip-upload.mjs --project <projectId> --file <archive.zip> [options]

Options:
  --api <url>          API base URL. Default: ${DEFAULT_API_URL}
  --email <email>      Login email. Default: ${DEFAULT_EMAIL}
  --password <value>   Login password. Default: ${DEFAULT_PASSWORD}
  --timeout-ms <ms>    Polling timeout. Default: ${DEFAULT_TIMEOUT_MS}
`);
}

function parseArgs(argv) {
  const out = {
    api: process.env.VIEWMARK_API_URL ?? DEFAULT_API_URL,
    email: process.env.VIEWMARK_SMOKE_EMAIL ?? DEFAULT_EMAIL,
    password: process.env.VIEWMARK_SMOKE_PASSWORD ?? DEFAULT_PASSWORD,
    timeoutMs: Number(process.env.VIEWMARK_SMOKE_TIMEOUT_MS ?? DEFAULT_TIMEOUT_MS),
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const value = argv[i + 1];
    if (!key.startsWith('--') || value === undefined || value.startsWith('--')) {
      throw new Error(`Missing value for ${key}`);
    }
    i += 1;
    switch (key) {
      case '--api':
        out.api = value;
        break;
      case '--email':
        out.email = value;
        break;
      case '--password':
        out.password = value;
        break;
      case '--project':
        out.projectId = value;
        break;
      case '--file':
        out.file = value;
        break;
      case '--timeout-ms':
        out.timeoutMs = Number(value);
        break;
      default:
        throw new Error(`Unknown argument: ${key}`);
    }
  }

  if (!out.projectId) throw new Error('Missing --project');
  if (!out.file) throw new Error('Missing --file');
  if (!Number.isFinite(out.timeoutMs) || out.timeoutMs <= 0) {
    throw new Error('--timeout-ms must be a positive number');
  }
  return out;
}

function joinUrl(base, path) {
  return `${base.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function cookieHeader(headers) {
  const cookies = headers.get('set-cookie')?.split(/,(?=[^;,]+=)/) ?? [];
  return cookies
    .map((v) => v.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

async function apiFetch(api, path, cookie, init = {}) {
  const headers = {
    ...(init.body && typeof init.body === 'string' ? { 'content-type': 'application/json' } : {}),
    ...(cookie ? { cookie } : {}),
    ...(init.headers ?? {}),
  };
  const res = await fetch(joinUrl(api, path), { ...init, headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(
      `${init.method ?? 'GET'} ${path} failed (${res.status}): ${text || res.statusText}`,
    );
  }
  if (res.status === 204) return undefined;
  return res.json();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const filePath = resolve(args.file);
  const fileName = basename(filePath);
  const size = statSync(filePath).size;

  if (extname(fileName).toLowerCase() !== '.zip') {
    throw new Error('Smoke script expects a .zip file');
  }

  console.log(`Logging in as ${args.email}...`);
  const loginRes = await fetch(joinUrl(args.api, '/auth/login'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: args.email, password: args.password }),
  });
  if (!loginRes.ok) {
    throw new Error(`Login failed (${loginRes.status}): ${await loginRes.text()}`);
  }
  const cookie = cookieHeader(loginRes.headers);
  if (!cookie) throw new Error('Login response did not include a session cookie');

  console.log(`Initializing upload for ${fileName} (${size} bytes)...`);
  const init = await apiFetch(args.api, `/projects/${args.projectId}/model-versions/init`, cookie, {
    method: 'POST',
    body: JSON.stringify({ fileName, size, contentType: 'application/zip' }),
  });

  console.log(`Uploading to ${init.upload.url}...`);
  const putRes = await fetch(init.upload.url, {
    method: init.upload.method,
    headers: {
      ...(init.upload.headers ?? { 'content-type': 'application/zip' }),
      'content-length': String(size),
    },
    body: createReadStream(filePath),
    duplex: 'half',
  });
  if (!putRes.ok) {
    throw new Error(`PUT upload failed (${putRes.status}): ${await putRes.text()}`);
  }

  console.log(`Completing upload for modelVersion=${init.modelVersion.id}...`);
  const completed = await apiFetch(
    args.api,
    `/projects/${args.projectId}/model-versions/${init.modelVersion.id}/complete`,
    cookie,
    { method: 'POST' },
  );
  console.log(`Queued as ${completed.sourceFormat}; status=${completed.status}`);

  const started = Date.now();
  for (;;) {
    const status = await apiFetch(
      args.api,
      `/model-versions/${init.modelVersion.id}/status`,
      cookie,
    );
    console.log(
      `${new Date().toISOString()} status=${status.status}${status.errorMessage ? ` error=${status.errorMessage}` : ''}`,
    );
    if (status.status === 'READY') {
      const version = await apiFetch(args.api, `/model-versions/${init.modelVersion.id}`, cookie);
      console.log(`READY modelVersion=${version.id} sourceFormat=${version.sourceFormat}`);
      return;
    }
    if (status.status === 'FAILED') {
      process.exitCode = 2;
      return;
    }
    if (Date.now() - started > args.timeoutMs) {
      throw new Error(`Timed out after ${args.timeoutMs} ms`);
    }
    await new Promise((resolvePoll) => setTimeout(resolvePoll, POLL_MS));
  }
}

main().catch((err) => {
  usage();
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

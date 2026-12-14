\set ON_ERROR_STOP on
BEGIN;
SET LOCAL statement_timeout = '45s';

INSERT INTO "Workspace" (id, name, slug, "updatedAt")
SELECT 'lab5-bench-workspace-' || n, 'Lab 5 SQL fixture', 'lab5-bench-' || n, now()
FROM generate_series(1, 100) AS n
ON CONFLICT (id) DO NOTHING;

INSERT INTO "Project" (id, "workspaceId", name, "updatedAt")
SELECT 'lab5-bench-project-' || n, 'lab5-bench-workspace-' || (1 + n % 100), 'Benchmark ' || n, now()
FROM generate_series(1, 10000) AS n
ON CONFLICT (id) DO NOTHING;

INSERT INTO "ModelVersion"
    (id, "projectId", version, "sourceFormat", status, "originalKey", "originalFileName",
     "originalSize", "updatedAt")
SELECT 'lab5-bench-model-' || n, 'lab5-bench-project-' || (1 + (n - 1) % 10000),
       1 + (n - 1) / 10000, 'GLB', 'READY', 'lab5-bench/model-' || n || '.glb',
       'model.glb', 8728 + n % 8800000, now()
FROM generate_series(1, 15000) AS n
ON CONFLICT (id) DO NOTHING;

UPDATE "Project"
SET "activeModelVersionId" = replace(id, 'project', 'model')
WHERE id LIKE 'lab5-bench-project-%' AND "activeModelVersionId" IS NULL;

INSERT INTO "ShareLink" (id, "projectId", "shareId", "allowComments")
SELECT 'lab5-bench-link-' || n, 'lab5-bench-project-' || (1 + (n - 1) % 10000),
       'lab5-bench-share-' || n, n % 4 = 0
FROM generate_series(1, 20000) AS n
ON CONFLICT (id) DO NOTHING;

INSERT INTO "SceneIssue"
    (id, "modelVersionId", type, severity, title, description, status, "createdAt", "updatedAt")
SELECT 'lab5-bench-issue-' || n,
       'lab5-bench-model-' || CASE WHEN n <= 150000 THEN 1 + (n - 1) % 15000 ELSE 5001 END,
       CASE WHEN n % 13 = 0 THEN 'ai.summary' ELSE 'scene.geometry.tri-count-heavy' END,
       (ARRAY['INFO', 'WARNING', 'CRITICAL'])[1 + n % 3]::"SceneIssueSeverity",
       'Synthetic geometry finding', 'Deterministic payload for PostgreSQL plan comparison.',
       (CASE WHEN n % 5 = 0 THEN 'RESOLVED' ELSE 'OPEN' END)::"SceneIssueStatus",
       TIMESTAMP '2026-01-01' + n * INTERVAL '1 second', now()
FROM generate_series(1, 150250) AS n
ON CONFLICT (id) DO NOTHING;

ANALYZE "ShareLink";
ANALYZE "Project";
ANALYZE "ModelVersion";
ANALYZE "SceneIssue";
COMMIT;

BEGIN READ ONLY;
SET LOCAL statement_timeout = '5s';

SELECT (SELECT count(*) FROM "ShareLink") AS share_links,
       (SELECT count(*) FROM "ModelVersion") AS model_versions,
       (SELECT count(*) FROM "SceneIssue") AS scene_issues;

EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM "ShareLink" WHERE "shareId" = :'share_id' LIMIT 1;

EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM "Project" WHERE id IN (:'project_id');

EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM "ModelVersion" WHERE id IN (:'model_id');

EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM "SceneIssue"
WHERE "modelVersionId" = :'model_id' AND status = 'OPEN' AND type <> 'ai.summary'
ORDER BY severity DESC, "createdAt" DESC LIMIT 50;

EXPLAIN (ANALYZE, BUFFERS)
SELECT count(*) FROM "SceneIssue"
WHERE "modelVersionId" = :'model_id' AND status = 'OPEN' AND type <> 'ai.summary';

COMMIT;

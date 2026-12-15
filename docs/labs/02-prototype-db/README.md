# ViewMark · Лабораторна №2 · Прототип і БД

Локальний пакет для підготовки окремого PR. Код застосунку звірено на `cfbed8dc80792bf96553b97a066cb28f057dd87a`.

- [Сценарій, перевірки та прогалини](verification.md)
- [Фактичний підрахунок SQL гостьових маршрутів](guest-sql-result.json)
- [ADR про PostgreSQL і Prisma](adr-0001-postgres-prisma.md)
- [ADR про контекст операції](adr-0002-operation-context.md)
- [Оригінальний запит та авторське спостереження](prompt-evidence.md)
- [Авторська специфікація](spec.md) і [авторський DEFENSE](DEFENSE.md)
- [Сценарій наскрізного тесту](process-id-smoke.cjs), [повторний живий прогін](process-id-followup-result.json) і [первинний прогін](process-id-smoke-result.json)
- [Повторний підрахунок SQL](guest-sql-followup-result.json) і [версія перевіреного коду](followup-source-manifest.json)

## Прототип без БД

Запуск із кореня репозиторію на Node.js 22.

~~~powershell
node --test docs/labs/02-prototype-db/guest-prototype.test.mjs
node docs/labs/02-prototype-db/guest-prototype.mjs
~~~

Перша команда проходить увесь HTTP-сценарій і сама закриває сервер. Друга виводить адресу loopback із вільним портом для ручних HTTP-запитів. Для прикладів використовуйте синтетичні дані.

| Крок | HTTP-контракт |
| --- | --- |
| Реєстрація та сесія | POST /auth/register, POST /auth/login, GET /auth/me, POST /auth/logout. Запити автора передають cookie vm_session. |
| Проєкт | POST /projects, GET /projects, GET /projects/:projectId. |
| Завантаження | POST /projects/:projectId/model-versions/init резервує версію, PUT за адресою upload.url приймає байти, POST /projects/:projectId/model-versions/:modelVersionId/complete ставить версію в чергу. Повторний complete повертає поточний стан. |
| Обробка | GET /model-versions/:modelVersionId/status показує OPTIMIZING, потім READY або FAILED. Успішна версія стає активною для проєкту. |
| Гостьовий доступ | POST /projects/:projectId/share-links, GET /share-links/:shareId, GET /share-links/:shareId/issues та GET файла сцени за modelUrl. PATCH /projects/:projectId/share-links/:shareId/revoke відкликає посилання. |
| Коментарі | GET і POST /share-links/:shareId/comments із modelVersionId та POST /share-links/:shareId/comments/:commentId/replies. Доступ автора до історичних коментарів іде через GET /model-versions/:modelVersionId/comments. |

Користувачі, сесії, проєкти й коментарі зберігаються в пам’яті процесу. Для демонстрації успіху завантажуйте [тестовий GLB на 544 байти](process-id-fixture.glb). Локальний симулятор переводить версію з черги в готовий стан незалежно від запитів статусу. Гість отримує бінарний файл фікстури через той самий гостьовий контракт. Прототип демонструє HTTP-поведінку. Реальний рендер у браузері, конвертація, черга, SQL і постійне сховище перевіряються окремими прогонами.

Цей прототип підготували після інтеграції БД. Перший доступний коміт 186ebda1cd025186293ee6489e2155b912c7c862 уже містить Prisma. За підтвердженням автора в чаті, викладач погодив пізнішу демонстрацію прототипу на тестових даних.

## Наскрізна перевірка `process_id`

Для наскрізного тесту потрібні підготовлений окремий клон з патчем і залежностями, згенерований Prisma Client та ізольована PostgreSQL зі схемою ViewMark. Скрипт обмежує цілі до PostgreSQL `127.0.0.1:24180/viewmark_lab2_process` і Redis `127.0.0.1:24181` та використовує в Redis окрему логічну БД 13. API тесту слухає лише loopback на порту 24182. Встанови для тестового процесу `DATABASE_URL`, `REDIS_HOST` та `REDIS_PORT` із цими адресами.

```powershell
node ./process-id-smoke.cjs ../../.. ./process-id-fixture.glb
```

Тест запускає API й воркер окремими процесами, реєструє тестового користувача та завантажує синтетичний GLB. Перевіряє HTTP-відповідь на завершення завантаження, перехід у `READY` і збіг `process_id` та `actor_id` у HTTP-лозі, логах воркера й рядках PostgreSQL. Звіт містить лише відібрані поля.

## Підрахунок SQL

Скрипт використовує ту саму ізольовану PostgreSQL, реальні Nest-маршрути та локальне файлове сховище. Redis для цієї перевірки не потрібен. Підготовка тестових записів відбувається перед виміром.

```powershell
node ./guest-sql-smoke.cjs ../../.. ./process-id-fixture.glb
```

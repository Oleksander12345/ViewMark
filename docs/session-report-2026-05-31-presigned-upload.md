# Звіт по сесії ViewMark — 2026-05-31

## Контекст

Обговорили 3 покращення архітектури:

1. **Direct-to-S3 presigned uploads** — клієнт пише в S3 напряму.
2. IndexedDB-кеш для локальної бази (повторні відкриття).
3. Backpressure на чергах BullMQ (обмеження накопичення задач).

У цій сесії **реалізовано пункт 1**. Пункти 2 і 3 — заплановано на майбутнє.

---

## ✅ Зроблено: presigned upload (файл більше не йде через RAM API)

### Новий потік завантаження

```text
init     → API валідує метадані, створює ModelVersion(UPLOADING), віддає presigned URL
PUT      → браузер вантажить файл НАПРЯМУ в MinIO (S3) / у /local-upload (local), з прогресом
complete → API перевіряє exists() у storage → enqueue → QUEUED
```

Раніше весь файл (до 1 ГБ) проходив через пам'ять API (`multer` memory storage).
Тепер байти йдуть напряму в об'єктне сховище — API бачить лише метадані.

### Змінені / додані файли

| Шар | Файл | Що додано |
| --- | --- | --- |
| **storage** | `packages/storage/src/types.ts` | `getSignedUploadUrl()` + типи `SignedUpload` / `SignedUploadInput` |
| **storage** | `packages/storage/src/s3.ts` | реальний presigned `PutObjectCommand` (TTL 30 хв) |
| **storage** | `packages/storage/src/local.ts` | URL на API-проксі `/local-upload/<key>` (per-segment encode) |
| **storage** | `packages/storage/src/factory.ts` | нова опційна env `LOCAL_STORAGE_UPLOAD_URL` |
| **storage** | `packages/storage/package.json` | підключено vitest (`test` скрипт) |
| **storage** | `packages/storage/test/signed-upload.test.ts` | 4 нові тести (новий файл) |
| **contracts** | `packages/contracts/src/index.ts` | `SignedUploadDto`, `InitUploadResponseDto` |
| **shared** | `packages/shared/src/schemas/model-versions.ts` | `initUploadSchema` + `InitUploadInput` (Zod) |
| **api** | `apps/api/src/modules/files/files.service.ts` | metadata-валідація (`ModelUploadMetadata`), `getSignedUploadUrl()` |
| **api** | `apps/api/src/modules/model-versions/model-versions.service.ts` | `initUpload()`, `completeUpload()` (ідемпотентний) |
| **api** | `apps/api/src/modules/model-versions/model-versions.controller.ts` | `POST .../init`, `POST .../:id/complete` |
| **api** | `apps/api/src/modules/model-versions/local-upload.controller.ts` | **новий** — `PUT /local-upload/*`, стрім у storage без буферизації |
| **api** | `apps/api/src/modules/model-versions/model-versions.module.ts` | реєстрація `LocalUploadController` |
| **api** | `apps/api/.env.example` | документація `LOCAL_STORAGE_UPLOAD_URL` |
| **web** | `apps/web/src/lib/api.ts` | `uploadModelVersionDirect()` + `putFileToSignedUrl()` (XHR-прогрес) |
| **web** | `apps/web/src/app/dashboard/projects/[projectId]/project-detail-client.tsx` | прямий upload, кнопка `Uploading… NN%` |

### Рішення за вимогами користувача

- ✔ Підтримано **обидва** storage-режими (S3/MinIO і local filesystem).
- ✔ **Прогрес-бар** завантаження (XHR замість fetch, бо fetch не дає upload-progress).
- ✔ Старий multipart `/upload` ендпоінт **збережено** (зворотна сумісність).

### Безпека local-проксі

`PUT /local-upload/*` пише у сховище **лише** якщо ключ збігається з ModelVersion
у статусі `UPLOADING` (тобто створеною легітимним `init`). Немає blind write-anywhere.
Роут активний тільки для local-адаптера; у S3-режимі браузер пише напряму в MinIO.

### Верифікація

```text
pnpm -w typecheck → PASS (15/15 проєктів)
pnpm -w test      → PASS (storage +4 нових тести, регресій немає)
```

> ⚠️ Застосунок вживу не запускався. Лишилось перевірити вручну:
> 1. Завантаження у свіжому incognito-вікні.
> 2. MinIO CORS на PUT (якщо S3-режим).
> 3. Великий файл (100–300 МіБ) — прогрес + відсутність росту RAM API.

---

## 📈 Яке покращення дало

| Метрика | До | Після |
| --- | --- | --- |
| RAM API під час завантаження | ~весь файл у буфері (до 1 ГБ) | ~0 (лише метадані) |
| Шлях байтів | браузер → API → MinIO | браузер → MinIO напряму |
| Ризик OOM на API при великих файлах | є | прибрано |
| Паралельні великі завантаження | кожне добиває RAM API | не конкурують за RAM API |
| Прогрес завантаження для юзера | немає | є (`NN%`) |
| Стеля розміру з боку API | впиралась у RAM | прибрана (тепер межа — конвертація 3ds Max) |

Підсумок: **API перестав бути вузьким місцем для завантаження.** Тепер
максимальний розмір файлу обмежений лише етапом конвертації 3ds Max та
рендерингом у браузері, а не пам'яттю API-процесу.

---

## 📋 Супутній аналіз (без змін коду)

1. **Архітектура** — повна мапа стеку та комунікації client↔server
   (REST + BullMQ + пряме читання з MinIO у браузері).
2. **Інвентаризація запису в S3** — усі місця `storage.put()`.
3. **Команди запуску** — щоденний / першоразовий / частинами + діагностика.
4. **Діагноз «300 МБ важко рендериться»** — за диспетчером: RAM 97%,
   рендер на слабкій Intel iGPU, RTX 4060 простоює.
   - Поточна практична межа: комфортно ~150–200 МіБ, на межі ~300 МіБ,
     жорсткий стоп ~400 МіБ (3ds Max `OutOfMemoryException`).
5. **План зниження споживання RAM** — операційні кроки (рендер на RTX, pagefile)
   + код (heap воркера, стрімінг чанків у `persist.ts`, decimation target,
   квантизація позицій, стиснення manifest).

---

## ▶️ Наступні кроки

- **Код RAM-оптимізації:** `--max-old-space-size` воркеру + стрімінг чанків
  у `scene-optimizer/src/persist.ts` + нижчий `DEFAULT_DECIMATION_TARGET`.
- **Пункт 2:** IndexedDB-кеш для повторних відкриттів.
- **Пункт 3:** backpressure на чергах BullMQ.
- **Ручна перевірка** presigned upload у живому застосунку.

> Усі зміни — лише в робочій директорії. Нічого не закомічено й не запушено.
> Реальні `.env`-файли не змінювались.

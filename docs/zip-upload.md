# ZIP uploads

ViewMark accepts `.zip` as a first-class upload format. The API inspects the
archive when the direct upload is completed, then routes it by contents:

- `.max` archive -> `MAX_ARCHIVE` -> MAX conversion worker.
- `.gltf`/`.glb` bundle -> `GLTF_ARCHIVE` -> model-processing worker.
- `.obj` bundle -> `OBJ_ARCHIVE` -> DCC conversion worker.

RAR and 7z are intentionally unsupported. Re-pack those archives as `.zip`.

## 3ds Max archive

Use one `.max` file plus any texture sidecars:

```text
room.zip
|-- room.max
|-- textures/
|   |-- fabric.jpg
|   `-- wood.png
`-- proxies/
    `-- ignored.txt
```

Rules:

- Include exactly one `.max` file.
- Textures may sit next to the scene or in nested folders.
- Supported texture extensions: `.jpg`, `.jpeg`, `.png`, `.webp`, `.bmp`,
  `.tga`, `.tif`, `.tiff`.
- The converter extracts the archive to a temporary folder and relinks missing
  bitmap textures by basename before exporting GLB.

## glTF bundle

Use one glTF scene file plus its `.bin` and texture sidecars:

```text
scene.zip
|-- scene.gltf
|-- scene.bin
`-- textures/
    |-- basecolor.png
    `-- normal.png
```

A ZIP with a single `.glb` is also valid. The worker extracts it and feeds the
result into the same optimization and scene-package pipeline as normal GLB
uploads.

## OBJ bundle

Use one `.obj` file plus its `.mtl` and texture sidecars:

```text
room.zip
|-- room.obj
|-- room.mtl
`-- textures/
    |-- wall.jpg
    `-- floor.png
```

Rules:

- Include exactly one `.obj` file.
- Include the `.mtl` referenced by `mtllib` when materials are needed.
- Keep texture paths relative to the `.mtl` file whenever possible.
- Multiple `.obj` files fail before conversion because ViewMark cannot safely
  guess the intended scene.

## Unsupported layouts

These fail before processing starts:

- Empty ZIP.
- ZIP with neither `.max`, `.gltf`/`.glb`, nor `.obj`.
- ZIP with more than one `.max`.
- ZIP with more than one `.gltf`, or more than one `.glb` when no `.gltf` is
  present.
- ZIP with more than one `.obj`.
- RAR or 7z archive.

Default limits:

- Compressed upload size: 5 GB (`MAX_ARCHIVE_UPLOAD_BYTES`).
- Uncompressed archive size: 25 GB (`MAX_ARCHIVE_UNCOMPRESSED_BYTES`).
- File count: 10,000 (`MAX_ARCHIVE_MAX_FILES`).

## Smoke test

With the API, workers, storage, Redis, and database running:

```powershell
node scripts/smoke-zip-upload.mjs `
  --project cmpqy5ddl0001ewv6uydsgu19 `
  --file "D:\path\scene.zip" `
  --timeout-ms 1800000
```

The script logs in as `dev@viewmark.local`, performs the direct upload, calls
`complete`, and polls until `READY`, `FAILED`, or timeout.

# MAX archive uploads

`.zip` bundles containing one `.max` file plus any sidecar texture files
the scene references. Lets designers ship a self-contained scene without
relying on every external bitmap living at the exact Windows path baked
into the `.max`.

## Why this exists

3ds Max stores absolute texture paths inside the `.max` file (e.g.
`D:\textures\fabric.jpg`). When that path doesn't resolve on the
converter worker's Windows host, the Autodesk glTF exporter silently
ships textureless geometry — `processed.glb` lands with `images: 0`,
`textures: 0`, and the dashboard shows an untextured scene.

Manual workarounds (mount a network share, recreate the original folder
structure, open 3ds Max and relink by hand) don't scale. A texture-aware
upload format does.

## Expected ZIP structure

Either layout works — the converter walks every directory inside the
archive looking for the `.max` and recognised texture files:

For generic ZIP support across MAX, glTF, and OBJ bundles, see
`docs/zip-upload.md`.

```
scene.zip
├── scene.max
├── fabric.jpg
└── wood.png
```

```
scene.zip
└── scene/
    ├── scene.max
    └── textures/
        ├── fabric.jpg
        └── wood.png
```

**Constraints:**

- Exactly **one** `.max` file. Zero `.max` files → 4xx upload reject.
  Multiple → reject with a list of basenames so the user knows which to
  drop.
- Textures with these extensions are picked up automatically:
  `.jpg .jpeg .png .webp .bmp .tga .tif .tiff`.
- Any other file is left on disk but ignored by the relink scan.

## Security limits

Enforced by the extractor (`apps/max-converter-worker/src/converters/archive-extract.ts`):

| Check | What's rejected |
|---|---|
| Path traversal (`../`, encoded `..`) | Entry skipped, counted in `rejectedEntries`. |
| Absolute paths inside the archive (Windows drive letters, POSIX `/foo`) | Same. |
| Backslashes in entry names | Same (yauzl normalizes to `/`; anything with `\` is suspicious). |
| Symlink entries (Unix `S_IFLNK` bit) | Skipped — never followed. |
| Script extensions: `.exe .bat .cmd .com .ps1 .sh .dll .scr` | Skipped — no legitimate use in a 3ds Max bundle. |
| Total file count > `MAX_ARCHIVE_MAX_FILES` (default 10 000) | Hard fail, conversion aborted before 3ds Max spawns. |
| Total uncompressed size > `MAX_ARCHIVE_UNCOMPRESSED_BYTES` (default 25 GB) | Hard fail — zip-bomb defence; check happens AS we write. |
| Compressed size > `MAX_ARCHIVE_UPLOAD_BYTES` (default 5 GB) | API rejects at `init` time, before bytes upload. |

## Asset relinking

After extraction the worker passes a `;`-joined list of asset search
roots to MAXScript via the new `assetSearchRoots:` CLI arg. MAXScript:

1. Recursively scans every root for the supported texture extensions
   above, building a `basename(lower) → fullPath` map.
2. Walks `getClassInstances Bitmaptexture` and, for any bitmap whose
   `doesFileExist` returns false, looks up the basename. On a hit the
   bitmap's `.filename` is rewritten.
3. Re-runs the inventory pass so `missingTextureCount` reflects the
   post-relink state.

The Conversion Report's **Texture pipeline** block then shows:

- "Relinked by basename: 7 of 9" — the delta the user actually cares about.
- "Missing after relink: 2" — how many we still couldn't find.
- An expandable list of relinked basenames (no full paths).

## Env limits

Set in `apps/max-converter-worker/.env` and `apps/api/.env` when the
defaults need to be raised:

```bash
# Per-archive caps (defaults shown).
MAX_ARCHIVE_UPLOAD_BYTES=5368709120         # 5 GB compressed
MAX_ARCHIVE_UNCOMPRESSED_BYTES=26843545600  # 25 GB
MAX_ARCHIVE_MAX_FILES=10000
```

`.zip` is accepted by default. At upload-complete time the API inspects the
archive and keeps MAX bundles on `MAX_ARCHIVE`, or reclassifies glTF bundles to
`GLTF_ARCHIVE`.

## What about RAR / 7z?

Not supported. The shortlist of pure-JS RAR decoders we evaluated either
lacks a security track record or pulls in a multi-MB WASM blob. The API
intercepts `.rar` and `.7z` uploads with a 400 ("Re-pack as .zip and
re-upload.") so the user gets a clear message instead of a generic
"unsupported".

Migrating to a maintained RAR decoder remains a future option, but the current
production path is ZIP-only.

## Known material limitations

The relink scan handles **bitmap textures**, not materials. Three real
designer cases still degrade:

- **V-Ray / Corona materials** — Autodesk's glTF exporter substitutes a
  fallback `Material`. Surface looks flat in the viewer. Enable
  `MAX_NORMALIZE_MATERIALS=true` on the worker for a conservative proxy
  step (Standard material carrying diffuse + diffuseMap only) — see
  the Conversion Report → **Material normalization** section.
- **Multimaterials** — supported, but only the slots that resolve to
  supported material classes survive.
- **`.dds` textures** — extracted but the Autodesk glTF exporter usually
  drops them. Plan: optional re-encode to PNG/JPEG in a future scene
  optimizer stage.

## Failure modes the operator sees

| Error message | Cause | Fix |
|---|---|---|
| "Archive rejected: Archive did not contain a .max file." | ZIP has only textures or only a `.fbx`. | Re-pack with the `.max` included. |
| "Archive rejected: Archive contained multiple .max files: …" | Designer zipped backup copies. | Keep only the one you want converted. |
| "Archive rejected: Archive exceeds the file-count cap (10 000)." | Designer zipped `node_modules`/`backup/` by mistake. | Trim or raise the env limit. |
| "Archive rejected: Archive would expand past the uncompressed-bytes cap …" | Genuine multi-GB texture set, or a zip-bomb. | Raise the env limit if the bundle is legitimate. |
| Conversion ran but textures missing | Bitmap referenced as `D:\path\file.jpg` is not present in the archive AND not in any sibling folder. | Check the dashboard's "Missing basenames" list. Re-add those files, repack. |

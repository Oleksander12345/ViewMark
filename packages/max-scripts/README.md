# @viewmark/max-scripts

MAXScript files driven by `apps/max-converter-worker` on a Windows machine
with Autodesk 3ds Max installed. These scripts are intentionally minimal —
they are the integration point we'll grow once a Windows test rig is
available.

## Files

- `export-to-glb.ms` — open a .max file and export to .glb. Writes a small
  JSON report (`report.json`) next to the output describing what was
  exported. Run via `3dsmaxbatch.exe`.
- `export-to-fbx.ms` — fallback path: export .max → .fbx if direct .glb
  export is not available in the installed 3ds Max version. The worker
  pipeline will later wire this up as a fallback (FBX → glTF via
  FBX2glTF), but it is not the primary path.

## Invocation

The converter spawns 3ds Max roughly like this:

```
3dsmaxbatch.exe path\to\export-to-glb.ms ^
  -mxsString "input:C:/viewmark/tmp/<job>/in.max" ^
  -mxsString "output:C:/viewmark/tmp/<job>/out.glb"
```

Use forward slashes in `-mxsString` path values. MAXScript treats backslash
escapes such as `\t` as control characters, so `C:\viewmark\tmp` can be
parsed as a broken path. The script reads `input` / `output` from
`maxOps.mxsCmdLineArgs[#input]` and `maxOps.mxsCmdLineArgs[#output]`.
Stdout/stderr is captured by the worker.

## What still needs work

- Texture collection (copy referenced bitmaps into the output dir so they
  travel with the .glb).
- Detect and warn about renderer-specific materials (V-Ray, Corona)
  that don't survive a glTF round-trip.
- Detect missing/required plugins before opening the scene to fail
  earlier with a clearer message.
- Handle scenes saved in newer 3ds Max versions than the converter
  installation supports.
- A pre-flight check that the installed 3ds Max version has the glTF
  exporter at all — older versions don't.

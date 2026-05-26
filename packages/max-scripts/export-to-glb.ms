--
-- ViewMark: export a .max scene to .glb
--
-- Invoked by apps/max-converter-worker on Windows via 3dsmaxbatch.exe:
--   3dsmaxbatch.exe export-to-glb.ms ^
--     -mxsString "input:C:\\path\\to\\in.max" ^
--     -mxsString "output:C:\\path\\to\\out.glb"
--
-- The script writes report.json next to the output describing the export
-- (object count, material count, warnings). The worker reads it and stores
-- it on the ModelVersion.metadata column.
--

(
    -- Resolve script arguments. 3dsmaxbatch.exe injects -mxsString pairs
    -- into the global scope as `inputArg`, `outputArg`, etc., but the
    -- convention used in modern Max is to read them through the cli
    -- helper. We accept both.
    local inputPath = (try (input) catch (undefined))
    local outputPath = (try (output) catch (undefined))

    if inputPath == undefined or outputPath == undefined then (
        format "ViewMark export: missing input/output arguments\n"
        quitMax #noPrompt exitCode:2
    )

    -- TODO: pre-flight checks
    --  * verify the glTF exporter is installed (older Max versions miss it)
    --  * report missing required plugins
    --  * detect V-Ray / Corona / Arnold materials and warn

    local objectCount = 0
    local materialCount = 0
    local missingTextures = #()
    local warnings = #()
    local success = false

    -- Open the scene. resetMaxFile silently first so leftover state from a
    -- previous batch run doesn't leak into this one.
    resetMaxFile #noPrompt
    if (not loadMaxFile inputPath useFileUnits:true quiet:true) then (
        format "ViewMark export: failed to load .max file: %\n" inputPath
        quitMax #noPrompt exitCode:3
    )

    objectCount = objects.count
    materialCount = sceneMaterials.count

    -- Detect missing textures (best-effort scan).
    for m in sceneMaterials do (
        try (
            for p in (getClassInstances Bitmaptexture target:m asArray:true) do (
                if p.filename != undefined and not (doesFileExist p.filename) then (
                    append missingTextures p.filename
                )
            )
        ) catch ()
    )

    -- The glTF exporter ships as `glTF Export` since 3ds Max 2023.
    -- Older versions need the FBX → glTF fallback (export-to-fbx.ms).
    try (
        exportFile outputPath #noPrompt selectedOnly:false using:GLTF_Export
        success = (doesFileExist outputPath)
    ) catch (
        append warnings (getCurrentException())
    )

    -- Emit a small JSON report next to the output. Hand-written JSON is fine
    -- here; the alternative is loading the .NET JSON serializer which is
    -- overkill for four fields.
    local reportPath = (getFilenamePath outputPath) + "report.json"
    local f = createFile reportPath
    format "{\n" to:f
    format "  \"success\": %,\n" (if success then "true" else "false") to:f
    format "  \"outputPath\": \"%\",\n" (substituteString outputPath "\\" "\\\\") to:f
    format "  \"objectCount\": %,\n" objectCount to:f
    format "  \"materialCount\": %,\n" materialCount to:f
    format "  \"missingTextures\": [" to:f
    for i = 1 to missingTextures.count do (
        if i > 1 then format ", " to:f
        format "\"%\"" (substituteString missingTextures[i] "\\" "\\\\") to:f
    )
    format "],\n" to:f
    format "  \"warnings\": [" to:f
    for i = 1 to warnings.count do (
        if i > 1 then format ", " to:f
        format "\"%\"" (substituteString (warnings[i] as string) "\"" "\\\"") to:f
    )
    format "]\n" to:f
    format "}\n" to:f
    close f

    if success then (
        quitMax #noPrompt exitCode:0
    ) else (
        quitMax #noPrompt exitCode:1
    )
)

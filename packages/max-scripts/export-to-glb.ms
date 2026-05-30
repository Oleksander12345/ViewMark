--
-- ViewMark: export a .max scene to .glb
--
-- Invoked by apps/max-converter-worker on Windows via 3dsmaxbatch.exe:
--   3dsmaxbatch.exe export-to-glb.ms ^
--     -mxsString "input:C:\\path\\to\\in.max" ^
--     -mxsString "output:C:\\path\\to\\out.glb"
--
-- The script writes report.json next to the output describing:
--   - object / material counts
--   - bitmap inventory: total, existing on disk, missing
--   - missing-bitmap absolute paths (worker sanitizes to basenames before
--     anything reaches the dashboard / public viewer payload)
--   - unsupported material class names (V-Ray, Corona, Arnold, etc.)
--   - which glTF Export options the script attempted, and whether each
--     attempt succeeded — we don't always know which property name the
--     installed Autodesk glTF Exporter exposes, so this is best-effort
--   - texture embedding mode used: "attempted-embed" | "exporter-default"
--   - export warnings
--   - output file size + success flag
--
-- Important: a missing bitmap is NEVER a fatal error. The exporter still
-- writes a .glb (without that texture); the worker treats it as a warning
-- and ViewMark renders the model with baseColorFactor where the bitmap is
-- absent.
--

(
    -- ----------------------------------------------------------------------
    -- CLI arg parsing
    -- ----------------------------------------------------------------------
    fn readCliArg argName =
    (
        local value = undefined
        try (value = maxOps.mxsCmdLineArgs[argName]) catch ()
        if value != undefined then (value as string) else undefined
    )

    local inputPath = readCliArg #input
    local outputPath = readCliArg #output

    if inputPath == undefined do (
        try (inputPath = input as string) catch ()
    )
    if outputPath == undefined do (
        try (
            local outputCandidate = output as string
            if outputCandidate != "output" do outputPath = outputCandidate
        ) catch ()
    )

    if inputPath == undefined or outputPath == undefined then (
        format "ViewMark export: missing input/output arguments\n"
        quitMax #noPrompt exitCode:2
    )

    -- ----------------------------------------------------------------------
    -- State accumulated for report.json
    -- ----------------------------------------------------------------------
    local objectCount = 0
    local materialCount = 0
    local bitmapTextureCount = 0
    local existingBitmapCount = 0
    local missingTextures = #()              -- absolute paths; sanitized by worker
    local unsupportedMaterialClasses = #()   -- e.g. "VRayMtl", "CoronaMtl"
    local embeddingAttempts = #()            -- log of (propName, ok, detail)
    local warnings = #()
    local success = false
    local textureEmbeddingMode = "unknown"

    -- Class names we recognise as "well-supported by the glTF exporter".
    -- Anything else gets logged so the dashboard can warn about renderer-
    -- specific material loss.
    local supportedMaterialClasses = #(
        "glTFMaterial",
        "PBRMetalRough",
        "PBRSpecGloss",
        "Physical_Material",
        "Multimaterial",
        "Shellac",
        "Blend"
    )

    fn classNameStringFor obj =
    (
        try ((classOf obj) as string) catch ("Unknown")
    )

    fn isSupportedMaterialClass clsName =
    (
        local lower = toLower clsName
        local found = false
        for c in supportedMaterialClasses do (
            if (toLower c) == lower do (found = true; exit)
        )
        found
    )

    -- ----------------------------------------------------------------------
    -- Open the scene
    -- ----------------------------------------------------------------------
    resetMaxFile #noPrompt
    if (not loadMaxFile inputPath useFileUnits:true quiet:true) then (
        format "ViewMark export: failed to load .max file: %\n" inputPath
        quitMax #noPrompt exitCode:3
    )

    objectCount = objects.count
    materialCount = sceneMaterials.count

    -- ----------------------------------------------------------------------
    -- Material + bitmap inventory
    -- ----------------------------------------------------------------------
    for m in sceneMaterials do (
        try (
            local cls = classNameStringFor m
            if (not (isSupportedMaterialClass cls)) do (
                if (findItem unsupportedMaterialClasses cls) == 0 do (
                    append unsupportedMaterialClasses cls
                )
            )
            for p in (getClassInstances Bitmaptexture target:m asArray:true) do (
                bitmapTextureCount += 1
                local bitmapFile = undefined
                try (bitmapFile = p.filename) catch ()
                if bitmapFile != undefined and bitmapFile != "" then (
                    if (doesFileExist bitmapFile) then (
                        existingBitmapCount += 1
                    ) else (
                        append missingTextures bitmapFile
                    )
                )
            )
        ) catch ()
    )

    -- ----------------------------------------------------------------------
    -- Try to configure the glTF Export plugin for embedded textures.
    --
    -- The Autodesk glTF Exporter is a black box from MAXScript's POV — the
    -- option-setting API has changed across Max 2023/2024/2025/2026. We
    -- attempt every known shape in try/catch and record which one stuck.
    --
    -- Outputting a `.glb` (not `.gltf`) already forces binary container;
    -- the open question is whether images are baked in or left as
    -- side-car files. We aim for baked-in.
    -- ----------------------------------------------------------------------

    fn tryExecute label scriptText =
    (
        local ok = false
        local detail = ""
        try (
            execute scriptText
            ok = true
            detail = "set"
        ) catch (
            detail = (try (getCurrentException() as string) catch ("error"))
        )
        append embeddingAttempts (#(label, ok, detail))
        ok
    )

    fn tryIniSetting label iniPath sectionName keyName valueText =
    (
        local ok = false
        local detail = ""
        try (
            setINISetting iniPath sectionName keyName valueText
            ok = true
            detail = "set"
        ) catch (
            detail = (try (getCurrentException() as string) catch ("error"))
        )
        append embeddingAttempts (#(label, ok, detail))
        ok
    )

    -- Newer 3ds Max versions expose options via a global GLTF_ExportOptions
    -- struct or via setINISetting on a plugin INI. Try every published path.
    local embeddedSomewhere = false

    if (tryExecute "g_glTFExporter.exportSettings.copyImageFiles=true" "g_glTFExporter.exportSettings.copyImageFiles = true") do (embeddedSomewhere = true)

    if (tryExecute "GLTF_Export.embedImages=true" "GLTF_Export.embedImages = true") do (embeddedSomewhere = true)

    if (tryExecute "GLTF_Export.options.embedImages=true" "GLTF_Export.options.embedImages = true") do (embeddedSomewhere = true)

    if (tryExecute "GLTF_Export.embedTextures=true" "GLTF_Export.embedTextures = true") do (embeddedSomewhere = true)

    tryExecute "GLTF_Export.binary=true" "GLTF_Export.binary = true"

    -- Plug-in INI fallback. The Autodesk exporter persists last-used UI
    -- options to GLTFExporter.ini under {3dsmax}\\plugcfg.
    try (
        local pluginIni = (getDir #pluginCfg) + "GLTFExporter.ini"
        if (doesFileExist pluginIni) then (
            tryIniSetting ("ini.copyImageFiles=true (" + pluginIni + ")") pluginIni "Settings" "CopyImageFiles" "1"
            tryIniSetting ("ini.format=glb (" + pluginIni + ")") pluginIni "Settings" "Format" "glb"
            tryIniSetting ("ini.embedTextures=true (" + pluginIni + ")") pluginIni "Settings" "EmbedTextures" "1"
            embeddedSomewhere = true
        )
    ) catch ()

    -- At this point we don't know with certainty whether embedding actually
    -- happened — the exporter may have ignored everything. We'll inspect
    -- the produced file afterwards via the worker; here we just record
    -- the intent.
    textureEmbeddingMode = if embeddedSomewhere then "attempted-embed" else "exporter-default"

    -- ----------------------------------------------------------------------
    -- Run the export
    -- ----------------------------------------------------------------------
    local outputFileSize = 0
    try (
        exportFile outputPath #noPrompt selectedOnly:false using:GLTF_Export
        success = (doesFileExist outputPath)
        if success then (
            try (outputFileSize = (getFileSize outputPath)) catch ()
        )
    ) catch (
        append warnings ("export-exception: " + (getCurrentException() as string))
    )

    if (not success) do (
        append warnings "export produced no .glb output"
    )

    -- ----------------------------------------------------------------------
    -- Emit report.json
    --
    -- Hand-rolled JSON. We cap arrays so a pathological scene with
    -- thousands of missing bitmaps doesn't write a multi-MB report — the
    -- worker caps again as defence in depth.
    -- ----------------------------------------------------------------------
    fn jsonEscapeString s =
    (
        local r = s as string
        r = substituteString r "\\" "\\\\"
        r = substituteString r "\"" "\\\""
        r = substituteString r (bit.intAsChar 10) "\\n"
        r = substituteString r (bit.intAsChar 13) "\\r"
        r = substituteString r (bit.intAsChar 9) "\\t"
        r
    )

    fn writeJsonStringArray f arr cap =
    (
        format "[" to:f
        local n = arr.count
        if n > cap do n = cap
        for i = 1 to n do (
            if i > 1 then format ", " to:f
            format "\"%\"" (jsonEscapeString arr[i]) to:f
        )
        format "]" to:f
    )

    fn jsonIntegerString value =
    (
        local text = value as string
        if text.count > 0 and text[text.count] == "L" do (
            text = substring text 1 (text.count - 1)
        )
        text
    )

    local reportPath = (getFilenamePath outputPath) + "report.json"
    local f = createFile reportPath

    format "{\n" to:f
    format "  \"success\": %,\n" (if success then "true" else "false") to:f
    format "  \"outputPath\": \"%\",\n" (jsonEscapeString outputPath) to:f
    format "  \"outputFileSize\": %,\n" (jsonIntegerString outputFileSize) to:f

    format "  \"objectCount\": %,\n" objectCount to:f
    format "  \"materialCount\": %,\n" materialCount to:f

    format "  \"bitmapTextureCount\": %,\n" bitmapTextureCount to:f
    format "  \"existingBitmapCount\": %,\n" existingBitmapCount to:f
    format "  \"missingTextures\": " to:f
    writeJsonStringArray f missingTextures 200
    format ",\n" to:f
    format "  \"missingTextureCount\": %,\n" missingTextures.count to:f

    format "  \"unsupportedMaterialClasses\": " to:f
    writeJsonStringArray f unsupportedMaterialClasses 50
    format ",\n" to:f

    format "  \"textureEmbeddingAttempted\": true,\n" to:f
    format "  \"textureEmbeddingMode\": \"%\",\n" textureEmbeddingMode to:f

    format "  \"embeddingAttempts\": [\n" to:f
    for i = 1 to embeddingAttempts.count do (
        local a = embeddingAttempts[i]
        if i > 1 then format ",\n" to:f
        format "    { \"key\": \"%\", \"ok\": %, \"detail\": \"%\" }" \
            (jsonEscapeString a[1]) \
            (if a[2] then "true" else "false") \
            (jsonEscapeString a[3]) to:f
    )
    format "\n  ],\n" to:f

    format "  \"warnings\": " to:f
    writeJsonStringArray f warnings 50
    format "\n" to:f

    format "}\n" to:f
    close f

    if success then (
        quitMax #noPrompt exitCode:0
    ) else (
        quitMax #noPrompt exitCode:1
    )
)

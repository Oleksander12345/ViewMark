--
-- ViewMark: export a .max scene to .glb (optionally SPLIT into parts)
--
-- Invoked by apps/max-converter-worker on Windows via 3dsmaxbatch.exe:
--   3dsmaxbatch.exe export-to-glb.ms ^
--     -mxsString "input:C:\\path\\to\\in.max" ^
--     -mxsString "output:C:\\path\\to\\out.glb" ^
--     -mxsString "splitStrategy:off|selected|merge" ^   (optional, default off)
--     -mxsString "splitBatchNodes:2000"                  (optional, default 2000)
--
-- SPLITTING (to bound 3ds Max peak RAM on heavy scenes):
--   off      — single export (legacy behaviour); writes <out>.glb.
--   selected — load the whole scene ONCE, then export node batches via
--              `selectedOnly:true`. Bounds the EXPORTER's working memory to one
--              batch; the load baseline stays (whole scene resident). Hierarchy
--              + materials intact. Safe.
--   merge    — never hold the whole scene: for each batch, resetMaxFile +
--              mergeMaxFile a subset of nodes, then export. Bounds BOTH the load
--              baseline and the exporter. Bigger RAM win, but a parent/child
--              split across batches can shift world transforms — verify per scene.
--
--   When splitting, parts are written as <outdir>/part.000.glb, part.001.glb, …
--   and listed in report.json `parts` (basenames). The worker uploads each part
--   and the optimizer merges their scene packages back into one.
--
-- The script writes report.json next to the output (counts, bitmap inventory,
-- missing textures, unsupported material classes, embedding attempts, warnings,
-- output size, success, splitStrategy, parts). A missing bitmap is NEVER fatal.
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
    local splitStrategy = readCliArg #splitStrategy
    local splitBatchNodesArg = readCliArg #splitBatchNodes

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

    if splitStrategy == undefined do splitStrategy = "off"
    splitStrategy = toLower splitStrategy
    local splitBatchNodes = 2000
    try (if splitBatchNodesArg != undefined do splitBatchNodes = (splitBatchNodesArg as integer)) catch ()
    if splitBatchNodes < 1 do splitBatchNodes = 2000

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
    local embeddingRecorded = false          -- only log embedding attempts once
    local warnings = #()
    local success = false
    local textureEmbeddingMode = "unknown"
    local parts = #()                         -- basenames of produced .glb parts

    local supportedMaterialClasses = #(
        "glTFMaterial", "PBRMetalRough", "PBRSpecGloss",
        "Physical_Material", "Multimaterial", "Shellac", "Blend"
    )

    fn classNameStringFor obj = ( try ((classOf obj) as string) catch ("Unknown") )

    fn isSupportedMaterialClass clsName =
    (
        local lower = toLower clsName
        local found = false
        for c in supportedMaterialClasses do ( if (toLower c) == lower do (found = true; exit) )
        found
    )

    -- Inventory the CURRENT scene's materials/bitmaps into the shared totals.
    -- Called once (off/selected) or per batch (merge); de-dups class names.
    fn inventoryCurrentScene =
    (
        objectCount += objects.count
        materialCount += sceneMaterials.count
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
                        if (doesFileExist bitmapFile) then ( existingBitmapCount += 1 )
                        else ( if (findItem missingTextures bitmapFile) == 0 do append missingTextures bitmapFile )
                    )
                )
            ) catch ()
        )
    )

    fn tryExecute label scriptText =
    (
        local ok = false
        local detail = ""
        try ( execute scriptText; ok = true; detail = "set" )
        catch ( detail = (try (getCurrentException() as string) catch ("error")) )
        if (not embeddingRecorded) do append embeddingAttempts (#(label, ok, detail))
        ok
    )

    fn tryIniSetting label iniPath sectionName keyName valueText =
    (
        local ok = false
        local detail = ""
        try ( setINISetting iniPath sectionName keyName valueText; ok = true; detail = "set" )
        catch ( detail = (try (getCurrentException() as string) catch ("error")) )
        if (not embeddingRecorded) do append embeddingAttempts (#(label, ok, detail))
        ok
    )

    -- Configure the Autodesk glTF Exporter for embedded textures. Idempotent;
    -- re-applied before every export (merge mode resets the scene each batch).
    fn configureEmbedding =
    (
        local embeddedSomewhere = false
        if (tryExecute "g_glTFExporter.exportSettings.copyImageFiles=true" "g_glTFExporter.exportSettings.copyImageFiles = true") do (embeddedSomewhere = true)
        if (tryExecute "GLTF_Export.embedImages=true" "GLTF_Export.embedImages = true") do (embeddedSomewhere = true)
        if (tryExecute "GLTF_Export.options.embedImages=true" "GLTF_Export.options.embedImages = true") do (embeddedSomewhere = true)
        if (tryExecute "GLTF_Export.embedTextures=true" "GLTF_Export.embedTextures = true") do (embeddedSomewhere = true)
        tryExecute "GLTF_Export.binary=true" "GLTF_Export.binary = true"
        try (
            local pluginIni = (getDir #pluginCfg) + "GLTFExporter.ini"
            if (doesFileExist pluginIni) then (
                tryIniSetting ("ini.copyImageFiles=true (" + pluginIni + ")") pluginIni "Settings" "CopyImageFiles" "1"
                tryIniSetting ("ini.format=glb (" + pluginIni + ")") pluginIni "Settings" "Format" "glb"
                tryIniSetting ("ini.embedTextures=true (" + pluginIni + ")") pluginIni "Settings" "EmbedTextures" "1"
                embeddedSomewhere = true
            )
        ) catch ()
        if (not embeddingRecorded) do (
            textureEmbeddingMode = if embeddedSomewhere then "attempted-embed" else "exporter-default"
            embeddingRecorded = true
        )
        embeddedSomewhere
    )

    fn padNum n =
    (
        local s = n as string
        while s.count < 3 do s = "0" + s
        s
    )

    -- Slice `arr` into sub-arrays of at most `size` elements.
    fn batchArray arr size =
    (
        local out = #()
        local i = 1
        while i <= arr.count do (
            local b = #()
            local j = i
            while j <= arr.count and j < (i + size) do ( append b arr[j]; j += 1 )
            append out b
            i += size
        )
        out
    )

    -- Run one export to `partPath`; record success + size; append to `parts`.
    fn runExport partPath selectedFlag =
    (
        configureEmbedding()
        local ok = false
        try (
            exportFile partPath #noPrompt selectedOnly:selectedFlag using:GLTF_Export
            ok = (doesFileExist partPath)
        ) catch (
            append warnings ("export-exception: " + (getCurrentException() as string))
        )
        if ok then ( append parts (filenameFromPath partPath); success = true )
        else ( append warnings ("export produced no output: " + partPath) )
        ok
    )

    local outDir = getFilenamePath outputPath

    -- ----------------------------------------------------------------------
    -- Drive the export per strategy
    -- ----------------------------------------------------------------------
    if splitStrategy == "merge" then (
        -- Never hold the whole scene: merge node-name batches one at a time.
        local names = #()
        try ( names = getMAXFileObjectNames inputPath ) catch (
            append warnings ("getMAXFileObjectNames failed: " + (getCurrentException() as string))
        )
        if names.count == 0 then (
            append warnings "merge strategy: no node names found; falling back to whole-scene load"
            resetMaxFile #noPrompt
            if (not loadMaxFile inputPath useFileUnits:true quiet:true) then (
                format "ViewMark export: failed to load .max file: %\n" inputPath
                quitMax #noPrompt exitCode:3
            )
            inventoryCurrentScene()
            runExport outputPath false
        ) else (
            local batches = batchArray names splitBatchNodes
            for bi = 1 to batches.count do (
                resetMaxFile #noPrompt
                local merged = false
                try (
                    mergeMaxFile inputPath batches[bi] #select #neverReparent quiet:true dupMtlAction:#useSceneMtlDups
                    merged = true
                ) catch (
                    append warnings ("mergeMaxFile batch " + (bi as string) + " failed: " + (getCurrentException() as string))
                )
                if merged do (
                    inventoryCurrentScene()
                    local partPath = outDir + "part." + (padNum (bi - 1)) + ".glb"
                    runExport partPath false
                )
            )
        )
    ) else (
        -- off + selected both load the whole scene once.
        resetMaxFile #noPrompt
        if (not loadMaxFile inputPath useFileUnits:true quiet:true) then (
            format "ViewMark export: failed to load .max file: %\n" inputPath
            quitMax #noPrompt exitCode:3
        )
        inventoryCurrentScene()

        if splitStrategy == "selected" then (
            local all = (objects as array)
            local batches = batchArray all splitBatchNodes
            for bi = 1 to batches.count do (
                try ( clearSelection() ) catch ()
                try ( select batches[bi] ) catch ()
                local partPath = outDir + "part." + (padNum (bi - 1)) + ".glb"
                runExport partPath true
            )
        ) else (
            -- off: single whole-scene export to the requested output path.
            runExport outputPath false
        )
    )

    local outputFileSize = 0
    if success and parts.count > 0 then (
        try ( outputFileSize = (getFileSize (outDir + parts[1])) ) catch ()
    )

    -- ----------------------------------------------------------------------
    -- Emit report.json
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
        if text.count > 0 and text[text.count] == "L" do ( text = substring text 1 (text.count - 1) )
        text
    )

    local reportPath = (getFilenamePath outputPath) + "report.json"
    local f = createFile reportPath

    format "{\n" to:f
    format "  \"success\": %,\n" (if success then "true" else "false") to:f
    format "  \"outputPath\": \"%\",\n" (jsonEscapeString outputPath) to:f
    format "  \"outputFileSize\": %,\n" (jsonIntegerString outputFileSize) to:f

    format "  \"splitStrategy\": \"%\",\n" splitStrategy to:f
    format "  \"parts\": " to:f
    writeJsonStringArray f parts 5000
    format ",\n" to:f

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

    if success then ( quitMax #noPrompt exitCode:0 )
    else ( quitMax #noPrompt exitCode:1 )
)

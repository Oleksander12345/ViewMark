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
    -- New CLI args (Part 4/5/6 of the archive-relink milestone). The worker
    -- joins multiple paths with ";" to dodge `-mxsString` quoting headaches.
    local assetSearchRootsArg = readCliArg #assetSearchRoots
    local normalizeMaterialsArg = readCliArg #normalizeMaterials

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

    -- Split a semicolon-joined path list into an array. The worker normalises
    -- each entry to forward slashes; we leave that as-is so doesFileExist /
    -- getFiles work on Windows native.
    fn splitSemicolons s =
    (
        local out = #()
        if s == undefined or s == "" then ( return out )
        local start = 1
        for i = 1 to s.count do (
            if s[i] == ";" do (
                if i > start do append out (substring s start (i - start))
                start = i + 1
            )
        )
        if start <= s.count do append out (substring s start (s.count - start + 1))
        out
    )
    local assetSearchRoots = splitSemicolons assetSearchRootsArg
    local normalizeMaterials = (normalizeMaterialsArg == "1" or normalizeMaterialsArg == "true")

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
    local partOutputSizes = #()               -- bytes, aligned with `parts`
    local partDurations = #()                 -- ms, aligned with `parts`
    -- Relink stage state (Part 4). `missingTextureCountBeforeRelink` is the
    -- count after the first inventory pass; the worker uses these to render
    -- the "before/after" delta on the dashboard. BASENAMES ONLY are echoed.
    local missingTextureCountBeforeRelink = 0
    local relinkedTextureCount = 0
    local missingTextureCountAfterRelink = 0
    local relinkedTextureBasenames = #()
    local assetSearchRootCount = assetSearchRoots.count
    -- Material proxy normalization state (Part 5). All zero when the
    -- `normalizeMaterials` arg is off.
    local normalizedMaterialCount = 0
    local normalizedMaterialClasses = #()
    local fallbackMaterialRisk = "unknown"

    -- Classes the Autodesk glTF exporter exports natively (with their maps).
    -- NB: legacy "Standardmaterial" is deliberately NOT here — the 2027 glTF
    -- exporter drops it to a black "fallback Material" and loses its diffuseMap,
    -- so it must be caught as unsupported and rebuilt as a glTFMaterial proxy by
    -- normalizeUnsupportedMaterials below (otherwise textures never reach the GLB).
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

    -- ----------------------------------------------------------------------
    -- Asset relink (Part 4 of the archive-relink milestone)
    -- ----------------------------------------------------------------------
    -- Lowercase the basename component of a path. Used as the index key so
    -- "Oak.JPG" in the scene matches "oak.jpg" on disk.
    fn toLowerBasename p =
    (
        local base = filenameFromPath p
        toLower (base as string)
    )

    -- Walk one root recursively, append every supported texture file to `acc`.
    -- 3ds Max's `getFiles` is non-recursive — we recurse manually via
    -- `getDirectories`. Capped via `maxFiles` so a pathological tree can't
    -- pin the script in a directory walk for minutes.
    fn collectTextureFilesRec root acc maxFiles =
    (
        if acc.count >= maxFiles do return acc
        local exts = #(".jpg",".jpeg",".png",".webp",".bmp",".tga",".tif",".tiff")
        for ext in exts do (
            try (
                local hits = getFiles (root + "\\*" + ext)
                for h in hits do (
                    if acc.count >= maxFiles do exit
                    append acc h
                )
            ) catch ()
        )
        try (
            local subs = getDirectories (root + "\\*")
            for sub in subs do (
                if acc.count >= maxFiles do exit
                collectTextureFilesRec sub acc maxFiles
            )
        ) catch ()
        acc
    )

    -- Build a `basename(lower) → fullPath` map across every asset search
    -- root. First-seen wins (we don't want a sibling-folder duplicate to
    -- override a sibling that actually matched). Returns a Dictionary.
    fn buildBasenameIndex roots =
    (
        local idx = dotNetObject "System.Collections.Generic.Dictionary`2[System.String,System.String]"
        local acc = #()
        for r in roots do collectTextureFilesRec r acc 20000
        for path in acc do (
            local key = toLowerBasename path
            if not (idx.ContainsKey key) do idx.Add key path
        )
        idx
    )

    -- Relink every missing BitmapTexture by basename. Returns nothing;
    -- mutates the module-level relink counters.
    fn relinkMissingBitmaps idx =
    (
        if idx == undefined do return undefined
        for p in (getClassInstances Bitmaptexture) do (
            local current = undefined
            try (current = p.filename) catch ()
            if current == undefined or current == "" do continue
            if doesFileExist current do continue
            local key = toLowerBasename current
            if idx.ContainsKey key then (
                try (
                    p.filename = idx.Item[key]
                    relinkedTextureCount += 1
                    local base = filenameFromPath idx.Item[key]
                    if (findItem relinkedTextureBasenames base) == 0 do append relinkedTextureBasenames base
                ) catch (
                    append warnings ("relink: assign failed for " + key)
                )
            )
        )
    )

    -- ----------------------------------------------------------------------
    -- Material proxy normalization v1 (Part 5)
    -- ----------------------------------------------------------------------
    -- Build a glTFMaterial proxy for one source material (the class the Autodesk
    -- glTF exporter exports natively — a Standard() proxy would itself fall back
    -- to black). Copies the channels the exporter understands; each is guarded so
    -- a missing/unreadable one is simply skipped. Returns the proxy, or undefined
    -- when nothing could be copied.
    fn buildGltfProxy m =
    (
        local proxy = glTFMaterial()
        try ( proxy.name = m.name + " (proxy)" ) catch ()
        local copiedAny = false
        -- diffuse colour + diffuse bitmap -> base colour
        try ( proxy.baseColor = m.diffuse; copiedAny = true ) catch ()
        try ( if (classOf m.diffuseMap == BitmapTexture) do ( proxy.baseColorMap = m.diffuseMap; copiedAny = true ) ) catch ()
        -- normal map: only a real Normal-Bump map carries a tangent-space normal;
        -- a plain grayscale bump is NOT a normal map, so we deliberately skip it.
        try (
            local bm = m.bumpMap
            if (bm != undefined) and (classOf bm == Normal_Bump) do (
                if (classOf bm.normal_map == BitmapTexture) do ( proxy.normalMap = bm.normal_map; copiedAny = true )
            )
        ) catch ()
        -- self-illumination -> emission
        try ( if (m.selfIllumAmount > 0) do ( proxy.emissionColor = m.selfIllumColor; copiedAny = true ) ) catch ()
        if copiedAny then proxy else undefined
    )

    -- Walk every scene material; rebuild classes the glTF exporter can't handle
    -- (e.g. legacy StandardMaterial, dropped to a black "fallback Material") as a
    -- glTFMaterial proxy. Recurses into Multimaterial sub-materials. NEVER mutates
    -- the saved .max file — the change lives only in the batch process.
    fn normalizeUnsupportedMaterials =
    (
        -- Snapshot `sceneMaterials` (a MaterialLibrary — `as array` throws on it)
        -- into a real array up front, because replaceInstances mutates the live
        -- library while we iterate. It's the list the exporter actually reads from.
        local snapshot = #()
        for i = 1 to sceneMaterials.count do append snapshot sceneMaterials[i]
        for i = 1 to snapshot.count do (
            local m = snapshot[i]
            try (
                if ((classOf m) == Multimaterial) then (
                    -- The Multimaterial container exports fine, but its sub-materials
                    -- may be unsupported (StandardMaterial -> black). Rebuild those in
                    -- place so each face's material survives.
                    for si = 1 to m.numsubs do (
                        local sub = m[si]
                        if (sub != undefined) do (
                            local subCls = classNameStringFor sub
                            if (not (isSupportedMaterialClass subCls)) do (
                                local p = buildGltfProxy sub
                                if (p != undefined) do (
                                    m[si] = p
                                    normalizedMaterialCount += 1
                                    if (findItem normalizedMaterialClasses subCls) == 0 do append normalizedMaterialClasses subCls
                                )
                            )
                        )
                    )
                ) else (
                    local cls = classNameStringFor m
                    if (not (isSupportedMaterialClass cls)) do (
                        local proxy = buildGltfProxy m
                        if (proxy != undefined) do (
                            -- Rebinds every node using this material to the proxy.
                            replaceInstances m proxy
                            normalizedMaterialCount += 1
                            if (findItem normalizedMaterialClasses cls) == 0 do append normalizedMaterialClasses cls
                        )
                    )
                )
            ) catch ()
        )
        -- Tag risk based on how much we changed. Operator-readable hint.
        if normalizedMaterialCount == 0 then ( fallbackMaterialRisk = "low" )
        else if normalizedMaterialCount < 5 then ( fallbackMaterialRisk = "medium" )
        else ( fallbackMaterialRisk = "high" )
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

    -- Run one export to `partPath`; record success + size + duration; append to `parts`.
    -- We snapshot `timeStamp()` around exportFile so the dashboard can show
    -- per-part durations independently of total job time.
    fn runExport partPath selectedFlag =
    (
        configureEmbedding()
        local ok = false
        local t0 = timeStamp()
        try (
            exportFile partPath #noPrompt selectedOnly:selectedFlag using:GLTF_Export
            ok = (doesFileExist partPath)
        ) catch (
            append warnings ("export-exception: " + (getCurrentException() as string))
        )
        local durationMs = (timeStamp() - t0)
        if ok then (
            append parts (filenameFromPath partPath)
            local sz = 0
            try ( sz = getFileSize partPath ) catch ()
            append partOutputSizes sz
            append partDurations durationMs
            success = true
        )
        else ( append warnings ("export produced no output: " + partPath) )
        ok
    )

    -- After a load + inventory pass, do relink + material normalization.
    -- Helper so we call the same sequence whether the strategy is off,
    -- selected, or merge.
    fn afterLoadHook =
    (
        missingTextureCountBeforeRelink = missingTextures.count
        if assetSearchRoots.count > 0 do (
            local idx = undefined
            try ( idx = buildBasenameIndex assetSearchRoots ) catch (
                append warnings ("buildBasenameIndex failed: " + (getCurrentException() as string))
            )
            if idx != undefined do (
                relinkMissingBitmaps idx
                -- Re-inventory bitmaps after relink so missingTextureCount
                -- reflects the post-relink state.
                missingTextures = #()
                bitmapTextureCount = 0
                existingBitmapCount = 0
                inventoryCurrentScene()
            )
        )
        missingTextureCountAfterRelink = missingTextures.count
        if normalizeMaterials do (
            try ( normalizeUnsupportedMaterials() ) catch (
                append warnings ("normalize: " + (getCurrentException() as string))
            )
        )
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
            afterLoadHook()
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
                    afterLoadHook()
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
        afterLoadHook()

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

    fn writeJsonIntegerArray f arr cap =
    (
        format "[" to:f
        local n = arr.count
        if n > cap do n = cap
        for i = 1 to n do (
            if i > 1 then format ", " to:f
            format "%" arr[i] to:f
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
    format "  \"partOutputSizes\": " to:f
    writeJsonIntegerArray f partOutputSizes 5000
    format ",\n" to:f
    format "  \"partDurations\": " to:f
    writeJsonIntegerArray f partDurations 5000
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

    -- Relink stage (Part 4). Always written so the worker can detect
    -- "stage ran but found nothing" vs "stage didn't run at all" (legacy).
    format "  \"missingTextureCountBeforeRelink\": %,\n" missingTextureCountBeforeRelink to:f
    format "  \"relinkedTextureCount\": %,\n" relinkedTextureCount to:f
    format "  \"missingTextureCountAfterRelink\": %,\n" missingTextureCountAfterRelink to:f
    format "  \"relinkedTextureBasenames\": " to:f
    writeJsonStringArray f relinkedTextureBasenames 200
    format ",\n" to:f
    format "  \"assetSearchRootCount\": %,\n" assetSearchRootCount to:f

    -- Material proxy normalization (Part 5). Zero when normalizeMaterials is off.
    format "  \"normalizedMaterialCount\": %,\n" normalizedMaterialCount to:f
    format "  \"normalizedMaterialClasses\": " to:f
    writeJsonStringArray f normalizedMaterialClasses 50
    format ",\n" to:f
    format "  \"fallbackMaterialRisk\": \"%\",\n" fallbackMaterialRisk to:f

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

--
-- ViewMark: fallback exporter — .max → .fbx
--
-- Older 3ds Max installations don't have the built-in glTF exporter. In
-- that case the worker pipeline will:
--   1. Use this script to export to .fbx.
--   2. Run FBX2glTF in a separate step to get the .glb that ViewMark serves.
--
-- The FBX → glTF step is not implemented yet; this script is the Windows
-- side prepared so the rest can be added without touching MAXScript again.
--
-- TODO before promoting this to the active path:
--  * collect/copy texture files alongside the .fbx
--  * embed media on FBX export so the FBX is self-contained
--  * report whether the source uses V-Ray / Corona / Arnold materials
--

(
    local inputPath = (try (input) catch (undefined))
    local outputPath = (try (output) catch (undefined))

    if inputPath == undefined or outputPath == undefined then (
        format "ViewMark fbx export: missing input/output arguments\n"
        quitMax #noPrompt exitCode:2
    )

    resetMaxFile #noPrompt
    if (not loadMaxFile inputPath useFileUnits:true quiet:true) then (
        format "ViewMark fbx export: failed to load .max file: %\n" inputPath
        quitMax #noPrompt exitCode:3
    )

    -- Configure FBX exporter to embed textures so the resulting .fbx is
    -- portable to the next pipeline stage.
    try (
        FBXExporterSetParam "EmbedTextures" true
        FBXExporterSetParam "Animation" false
        FBXExporterSetParam "ASCII" false
        FBXExporterSetParam "FileVersion" "FBX202000"
    ) catch ()

    local success = false
    try (
        exportFile outputPath #noPrompt selectedOnly:false using:FBXEXP
        success = (doesFileExist outputPath)
    ) catch ()

    if success then (
        quitMax #noPrompt exitCode:0
    ) else (
        quitMax #noPrompt exitCode:1
    )
)

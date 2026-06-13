import { spawn } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import type { DccConverter } from './registry';

export function buildBlenderObjScript(args: { inputPath: string; outputPath: string }): string {
  const input = JSON.stringify(args.inputPath);
  const output = JSON.stringify(args.outputPath);
  return `
import bpy
import os

bpy.ops.object.select_all(action='SELECT')
bpy.ops.object.delete()

input_path = ${input}
output_path = ${output}

if hasattr(bpy.ops.wm, "obj_import"):
    bpy.ops.wm.obj_import(filepath=input_path)
else:
    bpy.ops.import_scene.obj(filepath=input_path)

export_props = {p.identifier for p in bpy.ops.export_scene.gltf.get_rna_type().properties}
export_kwargs = {
    "filepath": output_path,
    "export_format": "GLB",
}
if "export_materials" in export_props:
    export_kwargs["export_materials"] = "EXPORT"
if "export_images" in export_props:
    export_kwargs["export_images"] = "AUTO"

bpy.ops.export_scene.gltf(**export_kwargs)

if not os.path.exists(output_path) or os.path.getsize(output_path) <= 0:
    raise RuntimeError("Blender glTF export finished without writing a non-empty GLB.")
`;
}

async function runProcess(command: string, args: string[], timeoutMs: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(command, args, { windowsHide: true });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      reject(new Error(`Blender conversion timed out after ${timeoutMs} ms.`));
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
      if (stdout.length > 8000) stdout = stdout.slice(-8000);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
      if (stderr.length > 8000) stderr = stderr.slice(-8000);
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.on('exit', (code) => {
      clearTimeout(timer);
      const output = `${stdout}\n${stderr}`.trim();
      if (code === 0 && !/Traceback \(most recent call last\)/.test(output)) {
        resolve();
      } else if (code === 0) {
        reject(new Error(`Blender reported a Python traceback. ${output}`.trim()));
      } else {
        reject(new Error(`Blender exited with code ${code}. ${output}`.trim()));
      }
    });
  });
}

export const blenderObjConverter: DccConverter & {
  commandFor(env: NodeJS.ProcessEnv): string;
} = {
  id: 'blender-obj',
  provider: 'BLENDER_HEADLESS',
  commandFor(env) {
    return env.BLENDER_PATH || env.DCC_BLENDER_PATH || 'blender';
  },
  async convert(input) {
    const command = blenderObjConverter.commandFor(input.env);
    const scriptDir = await mkdtemp(join(tmpdir(), 'viewmark-blender-'));
    const scriptPath = join(scriptDir, 'convert-obj.py');
    try {
      await writeFile(scriptPath, buildBlenderObjScript(input), 'utf8');

      const timeoutMs = Number(input.env.DCC_CONVERTER_TIMEOUT_MS ?? 10 * 60 * 1000);
      const args = ['--background', '--factory-startup', '--python', scriptPath];
      await runProcess(command, args, timeoutMs);

      return {
        command: `${command} --background --factory-startup --python convert-obj.py`,
        notes: {
          converter: 'blender-obj',
        },
      };
    } finally {
      await rm(scriptDir, { recursive: true, force: true });
    }
  },
};

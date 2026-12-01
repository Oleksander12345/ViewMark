import { describe, expect, it } from 'vitest';

import { blenderObjConverter, buildBlenderObjScript } from '../src/converters/blender';

describe('blender OBJ converter', () => {
  it('builds a script that imports OBJ and exports GLB', () => {
    const script = buildBlenderObjScript({
      inputPath: 'C:/tmp/archive/room.obj',
      outputPath: 'C:/tmp/out.glb',
    });

    expect(script).toContain('room.obj');
    expect(script).toContain('out.glb');
    expect(script).toContain('export_scene.gltf');
  });

  it('guards optional glTF export settings by Blender RNA support', () => {
    const script = buildBlenderObjScript({
      inputPath: 'C:/tmp/archive/room.obj',
      outputPath: 'C:/tmp/out.glb',
    });

    expect(script).toContain('export_props');
    expect(script).toContain('"export_images" in export_props');
    expect(script).not.toContain("export_images='AUTO'");
  });

  it('uses BLENDER_PATH when provided', () => {
    expect(blenderObjConverter.commandFor({ BLENDER_PATH: 'D:/Blender/blender.exe' })).toBe(
      'D:/Blender/blender.exe',
    );
  });
});

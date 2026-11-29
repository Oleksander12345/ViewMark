import { writeFile } from 'node:fs/promises';
import { extname } from 'node:path';

const output = process.argv[2];
const extension = output && extname(output);
if (extension !== '.glb' && extension !== '.gltf') {
  console.error('Usage: node scripts/create-review-fixture.mjs <output.glb|output.gltf>');
  process.exit(1);
}

// An asymmetric triangle leaves visible empty space inside its AABB for a
// negative surface-picking check. Its data stays in one file in both formats.
const positions = [-1, -1, 0, 2, -1, 0, -1, 1, 0];
const geometry = Buffer.alloc(positions.length * 4);
positions.forEach((value, index) => geometry.writeFloatLE(value, index * 4));
const gltf = {
  asset: { version: '2.0' },
  scene: 0,
  scenes: [{ nodes: [0] }],
  nodes: [{ name: 'Review triangle', mesh: 0 }],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  materials: [{ doubleSided: true, pbrMetallicRoughness: { baseColorFactor: [0.5, 0.3, 0.8, 1] } }],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 3,
      type: 'VEC3',
      min: [-1, -1, 0],
      max: [2, 1, 0],
    },
  ],
  bufferViews: [{ buffer: 0, byteLength: geometry.length, target: 34962 }],
  buffers: [{ byteLength: geometry.length }],
};

if (extension === '.gltf') {
  gltf.buffers[0].uri = `data:application/octet-stream;base64,${geometry.toString('base64')}`;
  await writeFile(output, JSON.stringify(gltf), { flag: 'wx' });
} else {
  const json = Buffer.from(JSON.stringify(gltf));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binaryOffset = 20 + jsonLength;
  const file = Buffer.alloc(binaryOffset + 8 + geometry.length);
  file.write('glTF');
  file.writeUInt32LE(2, 4);
  file.writeUInt32LE(file.length, 8);
  file.writeUInt32LE(jsonLength, 12);
  file.write('JSON', 16);
  file.fill(0x20, 20, binaryOffset);
  json.copy(file, 20);
  file.writeUInt32LE(geometry.length, binaryOffset);
  file.writeUInt32LE(0x004e4942, binaryOffset + 4);
  geometry.copy(file, binaryOffset + 8);
  await writeFile(output, file, { flag: 'wx' });
}

// Minimal typings for the Node-only bits the asset tests use (the project has no @types/node).
declare module 'node:fs' {
  export function readFileSync(path: string): Uint8Array;
}
declare module 'draco3dgltf' {
  const draco3d: { createDecoderModule(): Promise<unknown> };
  export default draco3d;
}

declare const lib: {
  pickFileArg(argv: string[], cwd: string): string | null;
  addRecent(list: string[], file: string, max?: number): string[];
  RECENT_MAX: number;
  isTemporary(file: string, dirs: string[]): boolean;
  windowTitle(name: string, dirty: boolean): string;
  bdxFile(content: Uint8Array): Buffer;
  decodeStructureFile(buf: Uint8Array): { kind: 'bdx' | 'mcstructure'; content: Buffer };
  validatePack(fs: typeof import('node:fs'), dir: string): { ok: true; name: string; version: string; minEngine: string } | { ok: false; error: string };
  packPath(root: string, rel: string): string | null;
  lenientJson(text: string): unknown;
};
export default lib;

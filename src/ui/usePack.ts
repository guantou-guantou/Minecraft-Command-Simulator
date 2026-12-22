import { useEffect, useState } from 'react';
import type { PackStatus } from './desktop.ts';
import { platform } from './platform.ts';
import { PackData, type PackReader } from '../resources/pack.ts';
import { cornerOf, decodeTga, entityTga, frameOf, tintByMask } from '../resources/tga.ts';
import { GRASS_TOP } from '../render/shapes.ts';

export interface PackState {
  status: PackStatus | null;
  data: PackData | null;
  loading: boolean;
  error: string | null;
}

const reader: PackReader = {
  list: async (dir) => (await platform?.packList(dir)) ?? [],
  text: async (rel) => (await platform?.packRead(rel, 'text')) ?? null,
  base64: async (rel) => (await platform?.packRead(rel, 'base64')) ?? null,
};

let state: PackState = { status: null, data: null, loading: false, error: null };
const listeners = new Set<(s: PackState) => void>();
const set = (s: Partial<PackState>) => {
  state = { ...state, ...s };
  listeners.forEach((l) => l(state));
};
let started = false;
const images = new Map<string, Promise<ImageBitmap | null>>();

async function use(status: PackStatus): Promise<void> {
  images.clear();
  if (!status.ok) return set({ status, data: null, loading: false, error: null });
  set({ status, data: null, loading: true, error: null });
  try {
    set({ data: await PackData.load(reader), loading: false });
  } catch (e) {
    set({ loading: false, error: (e as Error).message });
  }
}

/** Opens the folder dialog; a pack that passes the checks replaces the current one. */
export async function choosePack(): Promise<void> {
  if (!platform) return;
  set({ loading: true, error: null }); // the web version copies the pack, which takes a moment
  try {
    const s = await platform.packChoose();
    if (s.ok) await use(s);
    else set({ loading: false, error: s.error || null });
  } catch (e) {
    set({ loading: false, error: (e as Error).message });
  }
}

const bytesOf = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));

/** The image of a pack texture path (without extension): the .png, else the .tga. Null when there is neither. Cached per path. */
export function packImage(path: string): Promise<ImageBitmap | null> {
  let p = images.get(path);
  if (!p) {
    p = (async () => {
      const png = await platform?.packRead(`${path}.png`, 'base64');
      if (png) {
        try {
          const bmp = await createImageBitmap(new Blob([bytesOf(png)], { type: 'image/png' }));
          const first = state.data?.flipbooks.get(path);
          if (first === undefined || bmp.height <= bmp.width || (first + 1) * bmp.width > bmp.height) return bmp;
          const half = /_flow/.test(path) && bmp.width >= 32 ? bmp.width / 2 : bmp.width;
          return await createImageBitmap(bmp, 0, first * bmp.width, half, half);
        } catch {
          return null;
        }
      }
      const tga = await platform?.packRead(`${path}.tga`, 'base64');
      let img = tga ? decodeTga(bytesOf(tga)) : null;
      if (!img) return null;
      if (state.data?.overlays.has(path)) img = tintByMask(img, GRASS_TOP);
      else img = entityTga(img);
      const first = state.data?.flipbooks.get(path);
      if (first !== undefined) img = frameOf(img, first);
      if (/_flow/.test(path) && img.width >= 32) img = cornerOf(img, img.width / 2);
      return createImageBitmap(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.width, img.height));
    })();
    images.set(path, p);
  }
  return p;
}

/** The configured resource pack, loaded once for the whole app. */
export function usePack(): PackState {
  const [s, setS] = useState(state);
  useEffect(() => {
    listeners.add(setS);
    if (!started && platform) {
      started = true;
      void platform.packGet().then(use);
    }
    return () => {
      listeners.delete(setS);
    };
  }, []);
  return s;
}

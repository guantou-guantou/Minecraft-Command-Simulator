export interface Rgba {
  width: number;
  height: number;
  /** width * height * 4 bytes, rows from the top. */
  data: Uint8ClampedArray;
}

/** Decodes a Targa file: true-colour (24 or 32 bit) and grey (8 bit), plain or run-length encoded. Returns null for anything else. */
export function decodeTga(bytes: Uint8Array): Rgba | null {
  if (bytes.length < 18) return null;
  const idLen = bytes[0];
  const type = bytes[2];
  const width = bytes[12] | (bytes[13] << 8);
  const height = bytes[14] | (bytes[15] << 8);
  const bpp = bytes[16];
  const topDown = (bytes[17] & 0x20) !== 0;
  const grey = type === 3 || type === 11;
  const rle = type === 10 || type === 11;
  if (!(type === 2 || type === 10 || grey) || !width || !height || width * height > 16_777_216) return null;
  if (grey ? bpp !== 8 : bpp !== 24 && bpp !== 32) return null;
  const px = bpp / 8;
  const n = width * height;
  const raw = new Uint8Array(n * px);
  let p = 18 + idLen;
  if (rle) {
    for (let o = 0; o < raw.length;) {
      if (p >= bytes.length) return null;
      const h = bytes[p++];
      const count = (h & 0x7f) + 1;
      if (h & 0x80) {
        if (p + px > bytes.length) return null;
        for (let i = 0; i < count && o < raw.length; i++) for (let k = 0; k < px; k++) raw[o++] = bytes[p + k];
        p += px;
      } else {
        const len = count * px;
        if (p + len > bytes.length) return null;
        raw.set(bytes.subarray(p, p + Math.min(len, raw.length - o)), o);
        o += len;
        p += len;
      }
    }
  } else {
    if (p + raw.length > bytes.length) return null;
    raw.set(bytes.subarray(p, p + raw.length));
  }
  const data = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < height; y++) {
    const src = (topDown ? y : height - 1 - y) * width;
    for (let x = 0; x < width; x++) {
      const i = (src + x) * px;
      const o = (y * width + x) * 4;
      if (grey) data.set([raw[i], raw[i], raw[i], 255], o);
      else data.set([raw[i + 2], raw[i + 1], raw[i], px === 4 ? raw[i + 3] : 255], o);
    }
  }
  return { width, height, data };
}

/** For textures whose alpha channel is a tint mask: where it is set the colour is multiplied by `tint` (0..1), and the result is opaque. */
export function tintByMask(img: Rgba, tint: [number, number, number]): Rgba {
  const data = new Uint8ClampedArray(img.data);
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] > 127) for (let k = 0; k < 3; k++) data[i + k] = Math.round(data[i + k] * tint[k]);
    data[i + 3] = 255;
  }
  return { ...img, data };
}

/** The `index`-th square frame (counted from the top) of an image that is a column of frames; the image itself when it is not taller than wide or has fewer frames. */
export function frameOf(img: Rgba, index: number): Rgba {
  const size = img.width;
  if (img.height <= size || (index + 1) * size > img.height) return img;
  return { width: size, height: size, data: img.data.slice(index * size * size * 4, (index + 1) * size * size * 4) as Uint8ClampedArray };
}

/** The image with every pixel opaque: the alpha channel of the .tga entity textures is a material mask (glowing eyes), not transparency. */
export function opaque(img: Rgba): Rgba {
  const data = new Uint8ClampedArray(img.data);
  for (let i = 3; i < data.length; i += 4) data[i] = 255;
  return { ...img, data };
}

/**
 * A .tga entity texture as it is drawn. Its alpha is either a material mask (glowing eyes, a cat's collar: soft values spread
 * over the used texels, so the image must be drawn opaque) or real cut-out transparency (a phantom's wing tips, the outer layer
 * of a drowned, a dragon's wings: almost only 0 and nearly 255). The two are told apart by how many texels have a soft alpha.
 */
export function entityTga(img: Rgba): Rgba {
  let soft = 0;
  let clear = 0;
  for (let i = 3; i < img.data.length; i += 4) {
    if (img.data[i] === 0) clear++;
    else if (img.data[i] < 128) soft++;
  }
  const texels = img.data.length / 4;
  return clear > 0 && soft <= texels * 0.01 ? img : opaque(img);
}

/** The top-left `size` x `size` part of an image (the texture of a flowing liquid is drawn at twice the size). */
export function cornerOf(img: Rgba, size: number): Rgba {
  if (img.width <= size || img.height < size) return img;
  const data = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) data.set(img.data.subarray(y * img.width * 4, (y * img.width + size) * 4), y * size * 4);
  return { width: size, height: size, data };
}

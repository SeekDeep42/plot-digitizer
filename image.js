// Shared raster decoder. Preserve pngjs's original PNG pixel values.
import { readFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { PNG } from 'pngjs';

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const FORMATS = new Set(['jpeg', 'webp', 'tiff']);

function readImageBytes(path) {
  if (typeof path !== 'string' || path.trim() === '') throw new Error('image_path must be a non-empty string');
  if (!isAbsolute(path)) throw new Error('image_path must be an absolute path');
  return readFileSync(path);
}

// Keep the synchronous PNG helpers used by the existing tests and benchmark.
export function readPng(path) {
  return PNG.sync.read(readImageBytes(path));
}

export async function readImage(path) {
  const bytes = readImageBytes(path);
  if (bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    return PNG.sync.read(bytes);
  }

  // Load the native decoder only when a non-PNG image is requested.
  const { default: sharp } = await import('sharp');
  const image = sharp(bytes);
  const metadata = await image.metadata();
  if (!FORMATS.has(metadata.format)) {
    throw new Error('unsupported image format: use PNG, JPEG, WebP, or TIFF');
  }
  if (metadata.pages > 1) {
    throw new Error('animated or multi-page images are not supported; supply a single frame/page');
  }
  // No resizing or auto-orientation: keep the stored source-pixel coordinates.
  const { data, info } = await image.toColourspace('srgb').ensureAlpha()
    .raw({ depth: 'uchar' }).toBuffer({ resolveWithObject: true });
  return { width: info.width, height: info.height, data };
}

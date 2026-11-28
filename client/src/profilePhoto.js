import { api, upload } from './api.js';

export const PHOTO_MAX_BYTES = 2 * 1024 * 1024;
export const PHOTO_MIN_SIDE = 100;
export const PHOTO_MAX_SIDE = 8000;
export const PHOTO_ACCEPT = 'image/jpeg,image/png,image/webp';
export const PHOTO_RULES = 'JPG, PNG or WebP. Up to 2 MB. At least 100 × 100 pixels.';

function kindOf(b) {
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg';
  const png = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length >= 8 && png.every((v, i) => b[i] === v)) return 'png';
  const text = (from, to) => String.fromCharCode(...b.slice(from, to));
  if (b.length >= 12 && text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return 'webp';
  return null;
}

async function dimensionsOf(file) {
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  }
  const url = URL.createObjectURL(file);
  try {
    return await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
      img.onerror = reject;
      img.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function checkPhoto(file) {
  if (!file || file.size === 0) return 'The file is empty.';
  if (file.size > PHOTO_MAX_BYTES) return 'The photo is larger than 2 MB.';
  const head = new Uint8Array(await file.slice(0, 12).arrayBuffer());
  if (!kindOf(head)) return 'Only JPG, PNG or WebP photos are accepted.';
  let size;
  try {
    size = await dimensionsOf(file);
  } catch {
    return 'This image is damaged or could not be read. Choose another photo.';
  }
  if (Math.min(size.width, size.height) < PHOTO_MIN_SIDE) {
    return `The photo must be at least ${PHOTO_MIN_SIDE} × ${PHOTO_MIN_SIDE} pixels.`;
  }
  if (Math.max(size.width, size.height) > PHOTO_MAX_SIDE) {
    return `The photo is too large. The longest side can be at most ${PHOTO_MAX_SIDE} pixels.`;
  }
  return '';
}

export const NO_PHOTO_CHANGE = { file: null, remove: false };

export async function syncPhoto(path, photo) {
  if (photo.file) return (await upload(path, photo.file)).photoUrl;
  if (photo.remove) {
    await api(path, { method: 'DELETE' });
    return null;
  }
  return undefined;
}

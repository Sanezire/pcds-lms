import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import express from 'express';
import sharp from 'sharp';
import { config, MANAGER_ROLES } from './config.js';
import { query, withTransaction } from './db.js';
import { recordAudit } from './audit.js';
import { requireAuth, requireRole, httpError } from './middleware/auth.js';

// Profile photos of students and faculty.
//
// A photo arrives as the raw bytes of the file (no filename, no form fields, so
// nothing the visitor typed is ever used as a path). It is checked by its file
// signature, decoded and re-encoded by sharp (which drops EXIF and every other
// piece of metadata), and written under a random name. The database keeps only
// the relative path, e.g. profile-photos/3f9c...e1.webp.

export const MAX_PHOTO_BYTES = 2 * 1024 * 1024;
export const MIN_PHOTO_SIDE = 100;
export const MAX_PHOTO_SIDE = 8000;
const MAX_INPUT_PIXELS = 40_000_000;
const OUTPUT_SIDE = 800;

const TOO_LARGE = 'The photo is larger than 2 MB.';
const BAD_FORMAT = 'Only JPG, PNG or WebP photos are accepted.';
const DAMAGED = 'This image is damaged or could not be read. Choose another photo.';

const PHOTO_FOLDER = 'profile-photos';
const PHOTO_DIR = path.join(config.uploadDir, PHOTO_FOLDER);
const STORED_PATH = /^profile-photos\/[a-f0-9]{32}\.webp$/;
const FILE_NAME = /^[a-f0-9]{32}\.webp$/;

function sniff(buf) {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

const raw = express.raw({ type: () => true, limit: MAX_PHOTO_BYTES });

export function photoBody(req, res, next) {
  raw(req, res, (err) => {
    if (err) return next(err.type === 'entity.too.large' ? httpError(413, TOO_LARGE) : httpError(400, DAMAGED));
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) return next(httpError(400, 'Choose a photo to upload.'));
    next();
  });
}

export async function preparePhoto(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw httpError(400, 'Choose a photo to upload.');
  if (buffer.length > MAX_PHOTO_BYTES) throw httpError(413, TOO_LARGE);

  const kind = sniff(buffer);
  if (!kind) throw httpError(415, BAD_FORMAT);

  const open = () => sharp(buffer, { failOn: 'warning', limitInputPixels: MAX_INPUT_PIXELS });
  let meta;
  try {
    meta = await open().metadata();
  } catch {
    throw httpError(400, DAMAGED);
  }
  if (meta.format !== kind) throw httpError(415, BAD_FORMAT);
  if ((meta.pages || 1) > 1) throw httpError(400, 'Animated images are not accepted. Choose a still photo.');
  if (!meta.width || !meta.height || Math.min(meta.width, meta.height) < MIN_PHOTO_SIDE) {
    throw httpError(400, `The photo must be at least ${MIN_PHOTO_SIDE} × ${MIN_PHOTO_SIDE} pixels.`);
  }
  if (Math.max(meta.width, meta.height) > MAX_PHOTO_SIDE) {
    throw httpError(400, `The photo is too large. The longest side can be at most ${MAX_PHOTO_SIDE} pixels.`);
  }

  try {
    return await open()
      .rotate()
      .resize({ width: OUTPUT_SIDE, height: OUTPUT_SIDE, fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .webp({ quality: 85 })
      .toBuffer();
  } catch {
    throw httpError(400, DAMAGED);
  }
}

async function writePhoto(encoded) {
  await fs.mkdir(PHOTO_DIR, { recursive: true, mode: 0o750 });
  const name = `${crypto.randomBytes(16).toString('hex')}.webp`;
  await fs.writeFile(path.join(PHOTO_DIR, name), encoded, { flag: 'wx', mode: 0o640 });
  return `${PHOTO_FOLDER}/${name}`;
}

export async function removePhotoFile(stored) {
  if (typeof stored !== 'string' || !STORED_PATH.test(stored)) return;
  try {
    await fs.unlink(path.join(config.uploadDir, stored));
  } catch (err) {
    if (err.code !== 'ENOENT') console.error('Could not remove a profile photo file:', err.message);
  }
}

export function photoUrl(stored) {
  return typeof stored === 'string' && STORED_PATH.test(stored) ? `/api/photos/${stored.slice(PHOTO_FOLDER.length + 1)}` : null;
}

export async function servePhoto(req, res, next) {
  const file = req.params.file;
  if (typeof file !== 'string' || !FILE_NAME.test(file)) return next(httpError(404, 'Not found.'));
  res.sendFile(
    file,
    {
      root: PHOTO_DIR,
      dotfiles: 'deny',
      headers: {
        'Content-Type': 'image/webp',
        'Content-Disposition': 'inline',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'public, max-age=31536000, immutable',
      },
    },
    (err) => {
      if (err) next(httpError(404, 'Not found.'));
    }
  );
}

// Adds POST /:id/photo (upload or replace) and DELETE /:id/photo to a records router.
export function addPhotoRoutes(router, { category, table, idColumn, word, ensure = async () => {} }) {
  const guard = [requireAuth, requireRole(...MANAGER_ROLES)];

  async function loadOne(id) {
    await ensure();
    const rows = await query(`SELECT id, photo_path, full_name, ${idColumn} AS label FROM ${table} WHERE id = ?`, [id]);
    if (!rows[0]) throw httpError(404, `${word[0].toUpperCase()}${word.slice(1)} not found.`);
    return rows[0];
  }

  const idOf = (req) => {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) throw httpError(400, 'Invalid record.');
    return id;
  };

  router.post('/:id/photo', ...guard, photoBody, async (req, res, next) => {
    let created = null;
    try {
      const id = idOf(req);
      await loadOne(id);
      const encoded = await preparePhoto(req.body);
      created = await writePhoto(encoded);

      const previous = await withTransaction(async (tx) => {
        const [row] = await tx.query(`SELECT photo_path FROM ${table} WHERE id = ? FOR UPDATE`, [id]);
        if (!row) throw httpError(404, `${word[0].toUpperCase()}${word.slice(1)} not found.`);
        await tx.query(`UPDATE ${table} SET photo_path = ? WHERE id = ?`, [created, id]);
        return row.photo_path;
      });
      const stored = created;
      created = null;
      if (previous && previous !== stored) await removePhotoFile(previous);

      const person = await loadOne(id);
      await recordAudit(req, `${category}.photo`, `Updated the photo of ${word} ${person.full_name} (${person.label})`);
      res.json({ photoUrl: photoUrl(stored) });
    } catch (err) {
      if (created) await removePhotoFile(created);
      next(err);
    }
  });

  router.delete('/:id/photo', ...guard, async (req, res, next) => {
    try {
      const id = idOf(req);
      const person = await loadOne(id);
      await query(`UPDATE ${table} SET photo_path = NULL WHERE id = ?`, [id]);
      await removePhotoFile(person.photo_path);
      if (person.photo_path) {
        await recordAudit(req, `${category}.photo_remove`, `Removed the photo of ${word} ${person.full_name} (${person.label})`);
      }
      res.json({ photoUrl: null });
    } catch (err) {
      next(err);
    }
  });
}

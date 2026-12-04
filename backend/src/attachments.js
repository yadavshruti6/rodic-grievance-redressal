/**
 * Attachment validation (M-4) + orphan sweep (M-5).
 *
 * Allowed types are a small business set (PDF, images, Office, plain
 * text). Each type is checked three ways: the file extension, the
 * client-declared MIME type, and the actual magic bytes at the start of
 * the file — so a renamed .exe or an HTML file with a .pdf extension is
 * rejected even though its declared type looks fine. `text/html`,
 * `image/svg+xml`, `application/javascript` and executables are never
 * allowed: stored files must never become a stored-XSS vector if they
 * are ever served directly in future.
 *
 * Magic bytes are checked by hand (no new dependency) for exactly the
 * allowed set. Office OOXML files (.docx/.xlsx) are ZIP archives, so
 * they share the ZIP signatures; legacy .doc/.xls are OLE compound
 * documents with their own signature. Plain text has no magic — it is
 * validated as UTF-8 with no NUL byte and no markup-looking start.
 */

import fs from 'node:fs';
import path from 'node:path';

const PDF = [0x25, 0x50, 0x44, 0x46]; // %PDF
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];
const ZIP = [[0x50, 0x4b, 0x03, 0x04], [0x50, 0x4b, 0x05, 0x06], [0x50, 0x4b, 0x07, 0x08]];
const OLE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export const ALLOWED_ATTACHMENTS = [
  { ext: 'pdf', mimes: ['application/pdf'], magic: [PDF] },
  { ext: 'png', mimes: ['image/png'], magic: [PNG] },
  { ext: 'jpg', mimes: ['image/jpeg'], magic: [JPEG] },
  { ext: 'jpeg', mimes: ['image/jpeg'], magic: [JPEG] },
  { ext: 'docx', mimes: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'application/octet-stream', 'application/zip'], magic: ZIP },
  { ext: 'xlsx', mimes: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/octet-stream', 'application/zip'], magic: ZIP },
  { ext: 'doc', mimes: ['application/msword', 'application/octet-stream'], magic: [OLE] },
  { ext: 'xls', mimes: ['application/vnd.ms-excel', 'application/octet-stream'], magic: [OLE] },
  { ext: 'txt', mimes: ['text/plain'], magic: null }, // validated as text below
];

export const MAX_ATTACHMENTS_PER_GRIEVANCE = 10;
export const MAX_ATTACHMENT_BYTES_PER_GRIEVANCE = 100 * 1024 * 1024; // 100 MB

function extensionOf(filename) {
  const base = String(filename || '').split('/').pop().split('\\').pop();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

function allowedFor(filename, mimetype) {
  const ext = extensionOf(filename);
  const entry = ALLOWED_ATTACHMENTS.find((a) => a.ext === ext);
  if (!entry) return null;
  if (!entry.mimes.includes(String(mimetype || '').toLowerCase())) return null;
  return entry;
}

/**
 * Multer fileFilter: extension + declared MIME only (content is checked
 * by validateAttachmentFile after the upload). Rejects with a 400 error
 * so the file never reaches disk.
 */
export function attachmentFileFilter(req, file, cb) {
  const entry = allowedFor(file.originalname, file.mimetype);
  if (!entry) {
    const err = new Error(
      `Attachment type not allowed: ${extensionOf(file.originalname) || '(no extension)'} (${file.mimetype || 'unknown type'}). Allowed: pdf, png, jpg, jpeg, txt, doc, docx, xls, xlsx.`
    );
    err.status = 400;
    return cb(err);
  }
  return cb(null, true);
}

function startsWith(buf, sig) {
  if (buf.length < sig.length) return false;
  for (let i = 0; i < sig.length; i++) {
    if (buf[i] !== sig[i]) return false;
  }
  return true;
}

function isPlainText(buf) {
  // No NUL bytes, valid UTF-8, and not markup (HTML/SVG/XML/JS) in disguise.
  if (buf.includes(0)) return false;
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return false;
  }
  const stripped = text.replace(/^\uFEFF/, '').trimStart();
  return !stripped.startsWith('<');
}

/**
 * Verify the bytes on disk match the claimed type. Returns null when the
 * file is fine, otherwise a human-readable reason (the caller deletes
 * the file and answers 400).
 */
export function validateAttachmentFile(filePath, originalname, mimetype) {
  const entry = allowedFor(originalname, mimetype);
  if (!entry) return 'Attachment type not allowed';
  let head;
  try {
    const fd = fs.openSync(filePath, 'r');
    try {
      const buf = Buffer.alloc(8192);
      const n = fs.readSync(fd, buf, 0, buf.length, 0);
      head = buf.subarray(0, n);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return 'Could not read the uploaded file';
  }
  if (entry.magic === null) {
    // Plain text: validate the first 8 KB as text.
    return isPlainText(head) ? null : 'File content does not look like plain text';
  }
  if (!entry.magic.some((sig) => startsWith(head, sig))) {
    return `File content does not match its .${entry.ext} type`;
  }
  return null;
}

/**
 * L-7: cap the stored filename at 255 characters and strip CR/LF/control
 * characters (they would corrupt the Content-Disposition header and the
 * audit trail). Returns the cleaned name, or '' when nothing usable is
 * left (the caller answers 400).
 */
export function sanitizeFilename(name) {
  const cleaned = String(name || '')
    .split('')
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code >= 0x20 && code !== 0x7f;
    })
    .join('')
    .trim();
  if (!cleaned) return '';
  return cleaned.length > 255 ? cleaned.slice(0, 255) : cleaned;
}

/**
 * M-5: delete files in `uploadDir` that have no `attachments` row AND are
 * older than `olderThanMs` (default 1 hour — a file younger than that may
 * still be mid-upload, its row not yet written). Returns how many files
 * were checked and deleted. Sample files (sample-*.txt) are never touched.
 */
export async function sweepOrphanUploads(pool, uploadDir, olderThanMs = 60 * 60 * 1000) {
  let names;
  try {
    names = await fs.promises.readdir(uploadDir);
  } catch {
    return { checked: 0, deleted: 0, files: [] };
  }
  const { rows } = await pool.query('SELECT stored_name FROM attachments');
  const known = new Set(rows.map((r) => r.stored_name));
  const cutoff = Date.now() - olderThanMs;
  const deleted = [];
  for (const name of names) {
    if (name.startsWith('sample-')) continue;
    if (known.has(name)) continue;
    const full = path.join(uploadDir, name);
    let st;
    try {
      st = await fs.promises.stat(full);
    } catch {
      continue;
    }
    if (!st.isFile() || st.mtimeMs > cutoff) continue;
    try {
      await fs.promises.unlink(full);
      deleted.push(name);
    } catch {
      // Already gone or unreadable — leave it; the next sweep retries.
    }
  }
  return { checked: names.length, deleted: deleted.length, files: deleted };
}

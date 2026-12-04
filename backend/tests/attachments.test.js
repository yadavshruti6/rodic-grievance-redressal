/**
 * Unit tests for the pure attachment + validation helpers (M-4, M-7, L-7).
 * No server, no database — temp files under the OS temp dir only.
 * Run: npm test
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sanitizeFilename, validateAttachmentFile } from '../src/attachments.js';
import { isDateString, isIntString, isNonEmptyString, maxLength } from '../src/validate.js';

let tmp;
function writeTemp(name, bytes) {
  const p = path.join(tmp, name);
  fs.writeFileSync(p, bytes);
  return p;
}

describe('attachment + validation helpers', () => {
  before(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'rodic-attach-'));
  });
  after(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('sanitizeFilename strips control characters and caps at 255', () => {
    assert.equal(sanitizeFilename('invoice.pdf'), 'invoice.pdf');
    assert.equal(sanitizeFilename('a\rb\nc.pdf'), 'abc.pdf');
    assert.equal(sanitizeFilename('a\u0007b.txt'), 'ab.txt');
    assert.equal(sanitizeFilename('x'.repeat(300) + '.txt'), 'x'.repeat(255));
    assert.equal(sanitizeFilename('\r\n'), '');
    assert.equal(sanitizeFilename('  spaced name.pdf  '), 'spaced name.pdf');
  });

  it('validateAttachmentFile accepts real files and rejects impostors', () => {
    const pdf = writeTemp('real.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]));
    assert.equal(validateAttachmentFile(pdf, 'real.pdf', 'application/pdf'), null);
    const fakePdf = writeTemp('fake.pdf', Buffer.from('<html>not a pdf</html>', 'utf8'));
    assert.match(validateAttachmentFile(fakePdf, 'fake.pdf', 'application/pdf'), /does not match/);
    const png = writeTemp('real.png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
    assert.equal(validateAttachmentFile(png, 'real.png', 'image/png'), null);
    const txt = writeTemp('notes.txt', Buffer.from('plain text content', 'utf8'));
    assert.equal(validateAttachmentFile(txt, 'notes.txt', 'text/plain'), null);
    const markupTxt = writeTemp('markup.txt', Buffer.from('<svg onload=x></svg>', 'utf8'));
    assert.match(validateAttachmentFile(markupTxt, 'markup.txt', 'text/plain'), /plain text/);
    const exe = writeTemp('tool.pdf', Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
    assert.match(validateAttachmentFile(exe, 'tool.pdf', 'application/pdf'), /does not match/);
    const html = writeTemp('page.html', Buffer.from('<html></html>', 'utf8'));
    assert.match(validateAttachmentFile(html, 'page.html', 'text/html'), /not allowed/);
    const wrongMime = writeTemp('doc.pdf', Buffer.from([0x25, 0x50, 0x44, 0x46]));
    assert.match(validateAttachmentFile(wrongMime, 'doc.pdf', 'image/png'), /not allowed/);
  });

  it('validate.js helpers accept and reject correctly', () => {
    assert.equal(isIntString('42'), true);
    assert.equal(isIntString(42), true);
    assert.equal(isIntString('4a'), false);
    assert.equal(isIntString(''), false);
    assert.equal(isIntString(null), false);
    assert.equal(isDateString('2026-12-25'), true);
    assert.equal(isDateString('04/12/2026'), false);
    assert.equal(isDateString('2026-13-40'), false);
    assert.equal(isDateString('2026-02-30'), false);
    assert.equal(isDateString('2026-2-5'), false);
    assert.equal(isNonEmptyString('  x  '), true);
    assert.equal(isNonEmptyString('   '), false);
    assert.equal(isNonEmptyString(123), false);
    assert.equal(maxLength('abc', 3), true);
    assert.equal(maxLength('abcd', 3), false);
    assert.equal(maxLength(undefined, 3), true);
  });
});

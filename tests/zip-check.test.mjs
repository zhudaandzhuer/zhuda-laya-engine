import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { archiveConsumer } from '../packages/compiler/consumer-build.mjs';
import { testZip } from '../scripts/lib/zip-check.mjs';

// The checks use testZip where they ran `unzip -t`: it has to pass a good
// archive and stop on a damaged one, or it is not a check.
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhuda-zip-check-'));
  const web = path.join(root, 'web');
  fs.mkdirSync(path.join(web, 'assets/圖'), { recursive: true });
  fs.writeFileSync(path.join(web, 'index.html'), '<!doctype html><title>zip</title>'.repeat(40));
  fs.writeFileSync(path.join(web, 'assets/圖/名 稱.txt'), 'text '.repeat(500));
  // Random bytes do not get smaller; an empty file has nothing to inflate.
  fs.writeFileSync(path.join(web, 'assets/noise.bin'), crypto.randomBytes(4096));
  fs.writeFileSync(path.join(web, 'assets/empty.txt'), '');
  const file = path.join(root, 'game.zip');
  const report = archiveConsumer(web, file);
  return { root, file, report, bytes: fs.readFileSync(file) };
}

test('a written archive passes: every entry, its size and its CRC-32', () => {
  const { root, file, report, bytes } = fixture();
  try {
    const result = testZip(file);
    assert.equal(result.entries, report.entries);
    assert.equal(result.entries, 4);
    assert.equal(result.unpackedBytes, report.unpackedBytes);
    assert.deepEqual([...result.names].sort(), [
      'assets/empty.txt',
      'assets/noise.bin',
      'assets/圖/名 稱.txt',
      'index.html',
    ]);
    assert.deepEqual(testZip(bytes), result, 'bytes and a path read the same');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('a stored entry and a comment after the end record are read', () => {
  const name = Buffer.from('a.txt'),
    data = Buffer.from('stored as it is'),
    comment = Buffer.from('a comment');
  const checksum = bitwiseCrc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(46 + name.length, 12);
  end.writeUInt32LE(30 + name.length + data.length, 16);
  end.writeUInt16LE(comment.length, 20);
  const zip = Buffer.concat([local, name, data, central, name, end, comment]);
  assert.deepEqual(testZip(zip), { entries: 1, unpackedBytes: data.length, names: ['a.txt'] });
  // One byte of a stored entry: only the CRC can tell.
  const damaged = Buffer.from(zip);
  damaged[30 + name.length + 3] ^= 0xff;
  assert.throws(() => testZip(damaged), /a\.txt: CRC-32 differs/);
});

test('damage is an error that names what is wrong', () => {
  const { root, bytes } = fixture();
  try {
    const entries = [];
    for (
      let at = bytes.readUInt32LE(bytes.length - 6), index = 0;
      index < 4;
      index++, at += 46 + entries.at(-1).nameBytes
    )
      entries.push({
        at,
        nameBytes: bytes.readUInt16LE(at + 28),
        name: bytes.toString('utf8', at + 46, at + 46 + bytes.readUInt16LE(at + 28)),
        method: bytes.readUInt16LE(at + 10),
        packed: bytes.readUInt32LE(at + 20),
        localAt: bytes.readUInt32LE(at + 42),
      });
    const entry = (name) => entries.find((e) => e.name === name);
    const dataAt = (e) => e.localAt + 30 + e.nameBytes;
    const changed = (edit) => {
      const copy = Buffer.from(bytes);
      edit(copy);
      return copy;
    };
    const noise = entry('assets/noise.bin'),
      html = entry('index.html');
    assert.equal(html.method, 8, 'text is deflated');

    // One byte in the middle of an entry's data.
    assert.throws(
      () => testZip(changed((b) => (b[dataAt(noise) + 2000] ^= 0xff))),
      /assets\/noise\.bin: (CRC-32 differs|does not inflate)/,
    );
    // The deflated stream overwritten: no block type starts with these bits.
    assert.throws(
      () => testZip(changed((b) => b.fill(0xff, dataAt(html), dataAt(html) + html.packed))),
      /index\.html: (does not inflate|\d+ bytes, \d+ expected|CRC-32 differs)/,
    );
    // The recorded CRC of a deflated entry.
    assert.throws(
      () =>
        testZip(
          changed((b) => {
            b.writeUInt32LE(1, html.at + 16);
            b.writeUInt32LE(1, html.localAt + 14);
          }),
        ),
      /index\.html: CRC-32 differs/,
    );
    // The two headers of one entry disagree.
    assert.throws(
      () => testZip(changed((b) => b.writeUInt32LE(1, html.at + 24))),
      /index\.html: the local header and the central directory differ/,
    );
    // A truncated file has no end record where one must be.
    assert.throws(
      () => testZip(bytes.subarray(0, bytes.length - 5)),
      /no end-of-central-directory record/,
    );
    assert.throws(() => testZip(Buffer.alloc(0)), /no end-of-central-directory record/);
    assert.throws(
      () => testZip(Buffer.from('not an archive at all, only text')),
      /no end-of-central-directory record/,
    );
    // The end record counts an entry the directory does not have.
    assert.throws(
      () =>
        testZip(
          changed((b) => {
            b.writeUInt16LE(5, b.length - 14);
            b.writeUInt16LE(5, b.length - 12);
          }),
        ),
      /central directory entry 4 is not where it should be/,
    );
    // An entry behind a data descriptor is refused, not passed unread.
    assert.throws(
      () => testZip(changed((b) => b.writeUInt16LE(0x808, html.at + 8))),
      /index\.html: sizes in a data descriptor are not read/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// CRC-32 bit by bit, apart from the checker's table.
function bitwiseCrc32(bytes) {
  let n = 0xffffffff;
  for (const v of bytes) {
    n ^= v;
    for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1;
  }
  return (n ^ 0xffffffff) >>> 0;
}

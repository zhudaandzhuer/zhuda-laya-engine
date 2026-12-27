// What `unzip -t` did for the checks, without the command: a hosted Windows
// runner has no `unzip` on PATH (docs/plans/records/windows-acceptance/
// ci-02-task.md). Reads the archive the way a reader does, from the end
// record through the central directory to each entry, and inflates every
// entry to compare its size and CRC-32.
//
// It reads what `archiveConsumer` writes and what any plain archive has:
// stored or Deflate entries, one disk, no ZIP64, no encryption, sizes in the
// headers (no data descriptor). Anything else is an error, not a pass.
import fs from 'node:fs';
import zlib from 'node:zlib';

const END = 0x06054b50,
  CENTRAL = 0x02014b50,
  LOCAL = 0x04034b50;

const crcTable = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});
const crc32 = (bytes) => {
  let n = 0xffffffff;
  for (const v of bytes) n = crcTable[(n ^ v) & 255] ^ (n >>> 8);
  return (n ^ 0xffffffff) >>> 0;
};

/**
 * Test every entry of a ZIP, given as a path or as its bytes. Returns
 * `{ entries, unpackedBytes, names }`; throws with the entry's name on the
 * first thing that is wrong.
 */
export function testZip(source) {
  const zip = Buffer.isBuffer(source) ? source : fs.readFileSync(source);
  const fail = (message) => {
    throw Error(`ZIP check: ${message}`);
  };
  // The end record is the last 22 bytes, or earlier when a comment follows it.
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--)
    if (zip.readUInt32LE(at) === END && at + 22 + zip.readUInt16LE(at + 20) === zip.length) {
      end = at;
      break;
    }
  if (end < 0) fail('no end-of-central-directory record');
  const count = zip.readUInt16LE(end + 10),
    centralBytes = zip.readUInt32LE(end + 12),
    centralAt = zip.readUInt32LE(end + 16);
  if (zip.readUInt16LE(end + 4) !== 0 || zip.readUInt16LE(end + 6) !== 0)
    fail('more than one disk');
  if (zip.readUInt16LE(end + 8) !== count) fail('entry counts of the end record differ');
  if (count === 0xffff || centralAt === 0xffffffff || centralBytes === 0xffffffff)
    fail('ZIP64 is not read');
  if (centralAt + centralBytes !== end) fail('central directory does not end at the end record');

  const names = [],
    seen = new Set();
  let at = centralAt,
    unpackedBytes = 0,
    dataEnd = 0;
  for (let index = 0; index < count; index++) {
    if (at + 46 > end || zip.readUInt32LE(at) !== CENTRAL)
      fail(`central directory entry ${index} is not where it should be`);
    const flags = zip.readUInt16LE(at + 8),
      method = zip.readUInt16LE(at + 10),
      checksum = zip.readUInt32LE(at + 16),
      packed = zip.readUInt32LE(at + 20),
      size = zip.readUInt32LE(at + 24),
      nameBytes = zip.readUInt16LE(at + 28),
      extraBytes = zip.readUInt16LE(at + 30),
      commentBytes = zip.readUInt16LE(at + 32),
      localAt = zip.readUInt32LE(at + 42);
    if (at + 46 + nameBytes + extraBytes + commentBytes > end)
      fail(`central directory entry ${index} runs past the directory`);
    const name = zip.toString('utf8', at + 46, at + 46 + nameBytes);
    at += 46 + nameBytes + extraBytes + commentBytes;
    if (!name) fail(`entry ${index} has no name`);
    if (seen.has(name)) fail(`${name}: listed twice`);
    seen.add(name);
    if (flags & 0x1) fail(`${name}: encrypted`);
    if (flags & 0x8) fail(`${name}: sizes in a data descriptor are not read`);
    if (packed === 0xffffffff || size === 0xffffffff || localAt === 0xffffffff)
      fail(`${name}: ZIP64 is not read`);
    if (method !== 0 && method !== 8) fail(`${name}: compression method ${method}`);

    if (localAt + 30 > centralAt || zip.readUInt32LE(localAt) !== LOCAL)
      fail(`${name}: no local header at ${localAt}`);
    const localName = zip.readUInt16LE(localAt + 26),
      localExtra = zip.readUInt16LE(localAt + 28),
      dataAt = localAt + 30 + localName + localExtra;
    if (zip.toString('utf8', localAt + 30, localAt + 30 + localName) !== name)
      fail(`${name}: the local header names another file`);
    if (
      zip.readUInt16LE(localAt + 8) !== method ||
      zip.readUInt32LE(localAt + 14) !== checksum ||
      zip.readUInt32LE(localAt + 18) !== packed ||
      zip.readUInt32LE(localAt + 22) !== size
    )
      fail(`${name}: the local header and the central directory differ`);
    if (dataAt + packed > centralAt) fail(`${name}: its data runs into the central directory`);
    const data = zip.subarray(dataAt, dataAt + packed);
    let bytes;
    if (method === 0) {
      if (packed !== size) fail(`${name}: stored, but ${packed} bytes for a size of ${size}`);
      bytes = data;
    } else {
      try {
        bytes = zlib.inflateRawSync(data, { maxOutputLength: Math.max(size, 1) });
      } catch (error) {
        fail(`${name}: does not inflate (${error.message})`);
      }
    }
    if (bytes.length !== size) fail(`${name}: ${bytes.length} bytes, ${size} expected`);
    if (crc32(bytes) !== checksum) fail(`${name}: CRC-32 differs`);
    names.push(name);
    unpackedBytes += size;
    dataEnd = Math.max(dataEnd, dataAt + packed);
  }
  if (at !== end) fail('central directory is longer than its entries');
  if (dataEnd > centralAt) fail('entry data runs into the central directory');
  return { entries: count, unpackedBytes, names };
}

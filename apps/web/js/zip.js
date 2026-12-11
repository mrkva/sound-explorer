/**
 * A minimal ZIP writer for downloads made in the browser (web app only).
 * Files are stored without compression: the contents are WAV audio, which
 * barely compresses, and storing lets the archive be assembled from Blobs
 * without holding everything in memory at once.
 *
 * Plain ZIP (no ZIP64): each file and the whole archive must stay under 4 GB.
 */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

async function crc32OfBlob(blob) {
  let crc = 0xFFFFFFFF;
  const CHUNK = 8 * 1024 * 1024;
  for (let pos = 0; pos < blob.size; pos += CHUNK) {
    const bytes = new Uint8Array(await blob.slice(pos, pos + CHUNK).arrayBuffer());
    for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xFF] ^ (crc >>> 8);
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

export const ZIP_MAX_BYTES = 0xFFFFFFFF;

/**
 * @param {{name: string, blob: Blob}[]} entries  names must be unique; "/" makes folders
 * @param {(done: number, total: number) => void} [onProgress]
 * @returns {Promise<Blob>}
 */
export async function buildZip(entries, onProgress) {
  if (entries.length > 0xFFFF) throw new Error('Too many files for one ZIP');
  const encoder = new TextEncoder();
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

  const parts = [];
  const central = [];
  let offset = 0;

  for (let i = 0; i < entries.length; i++) {
    const { name, blob } = entries[i];
    const nameBytes = encoder.encode(name);
    if (blob.size > ZIP_MAX_BYTES || offset + blob.size + nameBytes.length + 30 > ZIP_MAX_BYTES) {
      throw new Error('The archive would be larger than 4 GB');
    }
    const crc = await crc32OfBlob(blob);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034B50, true);
    local.setUint16(4, 20, true);            // version needed
    local.setUint16(6, 0x0800, true);        // names are UTF-8
    local.setUint16(8, 0, true);             // stored
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(local.buffer, nameBytes, blob);

    const entry = new DataView(new ArrayBuffer(46));
    entry.setUint32(0, 0x02014B50, true);
    entry.setUint16(4, 20, true);            // version made by
    entry.setUint16(6, 20, true);            // version needed
    entry.setUint16(8, 0x0800, true);
    entry.setUint16(10, 0, true);
    entry.setUint16(12, dosTime, true);
    entry.setUint16(14, dosDate, true);
    entry.setUint32(16, crc, true);
    entry.setUint32(20, blob.size, true);
    entry.setUint32(24, blob.size, true);
    entry.setUint16(28, nameBytes.length, true);
    entry.setUint32(42, offset, true);       // where the local header starts
    central.push(entry.buffer, nameBytes);

    offset += 30 + nameBytes.length + blob.size;
    if (onProgress) onProgress(i + 1, entries.length);
  }

  const centralSize = central.reduce((n, p) => n + p.byteLength, 0);
  if (offset + centralSize > ZIP_MAX_BYTES) throw new Error('The archive would be larger than 4 GB');
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054B50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  return new Blob([...parts, ...central, end.buffer], { type: 'application/zip' });
}

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, byte) => {
  for (let bit = 0; bit < 8; bit += 1) {
    byte = byte & 1 ? 0xedb88320 ^ (byte >>> 1) : byte >>> 1;
  }
  return byte;
});

function crc32(bytes) {
  let checksum = 0xffffffff;
  for (const byte of bytes) checksum = CRC_TABLE[(checksum ^ byte) & 0xff] ^ (checksum >>> 8);
  return (checksum ^ 0xffffffff) >>> 0;
}

/** ZIP32 with UTF-8 names and a fixed DOS timestamp for reproducible archives. */
export function zipParts(entries, { deflate } = {}) {
  const encoder = new TextEncoder();
  const localRecords = [];
  const directory = [];
  const paths = new Set();
  const method = deflate ? 8 : 0;
  let offset = 0;
  let directorySize = 0;
  if (entries.length >= 0xffff) throw new Error('Too many ZIP entries.');

  for (const { name, data } of entries) {
    const nameBytes = encoder.encode(name);
    if (!nameBytes.length || nameBytes.length > 0xffff || paths.has(name)
      || name.includes('\\') || name.split('/').some((part) => !part || part === '.' || part === '..')) {
      throw new Error('Invalid or repeated ZIP path.');
    }
    paths.add(name);
    const bytes = typeof data === 'string' ? encoder.encode(data) : data;
    const payload = deflate ? deflate(bytes) : bytes;
    const crc = crc32(bytes);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, method, true);
    local.setUint16(12, 0x21, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, payload.length, true);
    local.setUint32(22, bytes.length, true);
    local.setUint16(26, nameBytes.length, true);

    const central = new DataView(new ArrayBuffer(46));
    central.setUint32(0, 0x02014b50, true);
    central.setUint16(4, 20, true);
    central.setUint16(6, 20, true);
    central.setUint16(8, 0x0800, true);
    central.setUint16(10, method, true);
    central.setUint16(14, 0x21, true);
    central.setUint32(16, crc, true);
    central.setUint32(20, payload.length, true);
    central.setUint32(24, bytes.length, true);
    central.setUint16(28, nameBytes.length, true);
    central.setUint32(38, 0o644 << 16, true);
    central.setUint32(42, offset, true);

    localRecords.push(new Uint8Array(local.buffer), nameBytes, payload);
    directory.push(new Uint8Array(central.buffer), nameBytes);
    offset += local.byteLength + nameBytes.length + payload.length;
    directorySize += central.byteLength + nameBytes.length;
    if (bytes.length >= 0xffffffff || offset + directorySize >= 0xffffffff) {
      throw new Error('This export exceeds the ZIP size limit.');
    }
  }

  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, directorySize, true);
  end.setUint32(16, offset, true);
  return [...localRecords, ...directory, new Uint8Array(end.buffer)];
}

import { deflateRawSync } from 'node:zlib';

const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});

function entry(name, data, offset) {
  const path = Buffer.from(name, 'utf8');
  const compressed = data.length >= 32768 ? deflateRawSync(data, { level: 4 }) : data;
  const stored = compressed.length < data.length ? compressed : data;
  let crc = 0xffffffff;
  for (const byte of data) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  const local = Buffer.alloc(30);
  const central = Buffer.alloc(46);
  local.writeUInt32LE(0x04034b50);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x800, 6);
  local.writeUInt16LE(stored === data ? 0 : 8, 8);
  local.writeUInt16LE(33, 12);
  local.writeUInt32LE((crc ^ 0xffffffff) >>> 0, 14);
  local.writeUInt32LE(stored.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(path.length, 26);
  local.copy(central, 6, 4);
  central.writeUInt32LE(offset, 42);
  return { local: Buffer.concat([local, path, stored]), central: Buffer.concat([central, path]) };
}

function endRecord(count, size, offset) {
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(count, 8);
  end.writeUInt16LE(count, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return end;
}

export function createZip(files) {
  const local = [];
  const central = [];
  let offset = 0;
  let size = 0;
  for (const [name, data] of files) {
    const item = entry(name, data, offset);
    local.push(item.local);
    central.push(item.central);
    offset += item.local.length;
    size += item.central.length;
  }
  return Buffer.concat([...local, ...central, endRecord(files.size, size, offset)]);
}

export function addCollectorConfig(zip, config) {
  return appendZipEntries(zip, new Map([['collector.json', Buffer.from(JSON.stringify(config))]]));
}

export function appendZipEntries(zip, files) {
  const end = zip.subarray(-22);
  const offset = end.readUInt32LE(16);
  const size = end.readUInt32LE(12);
  if (end.readUInt32LE(0) !== 0x06054b50 || offset + size !== zip.length - end.length) {
    throw new Error('采集助手安装包格式有误');
  }
  const local = [];
  const central = [];
  let nextOffset = offset;
  let nextSize = size;
  for (const [name, data] of files) {
    const file = entry(name, data, nextOffset);
    local.push(file.local);
    central.push(file.central);
    nextOffset += file.local.length;
    nextSize += file.central.length;
  }
  return Buffer.concat([zip.subarray(0, offset), ...local, zip.subarray(offset, offset + size), ...central,
    endRecord(end.readUInt16LE(10) + files.size, nextSize, nextOffset)]);
}

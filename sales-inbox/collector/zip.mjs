import { deflateRawSync } from 'node:zlib';

export const collectorLauncher = script => Buffer.from([
  '@echo off', 'setlocal',
  '"%SystemRoot%\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0' + script + '" %*',
  'set "SALES_COLLECTOR_EXIT=%errorlevel%"',
  'if not "%SALES_COLLECTOR_EXIT%"=="0" pause',
  'exit /b %SALES_COLLECTOR_EXIT%',
  '',
].join('\r\n'), 'ascii');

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

function assembleZip(files, pack) {
  const local = [];
  const central = [];
  let offset = 0;
  let size = 0;
  for (const file of files) {
    const item = pack(file, offset);
    local.push(item.local);
    central.push(item.central);
    offset += item.local.length;
    size += item.central.length;
  }
  return Buffer.concat([...local, ...central, endRecord(local.length, size, offset)]);
}

export function createZip(files) {
  return assembleZip(files, ([name, data], offset) => entry(name, data, offset));
}

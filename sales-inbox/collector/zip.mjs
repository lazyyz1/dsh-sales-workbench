import { deflateRawSync } from 'node:zlib';

const installerName = '安装采集助手.cmd';
const installFolder = 'InstallData';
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

export function addCollectorConfig(zip, config) {
  const files = [
    { name: installerName, data: collectorLauncher(installFolder + '\\tools\\install.ps1') },
    { name: installFolder + '/collector.json', data: Buffer.from(JSON.stringify(config)) },
  ];
  for (const record of zipRecords(zip)) {
    if ([installerName, '安装销售工作台.cmd'].includes(record.name)) continue;
    files.push({ ...record, name: installFolder + '/' + record.name });
  }
  return assembleZip(files, (file, offset) => file.local ? relocate(file, offset) : entry(file.name, file.data, offset));
}

function directoryBounds(zip) {
  const end = zip.subarray(-22);
  if (end.length !== 22 || end.readUInt32LE(0) !== 0x06054b50) throw new Error('采集助手安装包格式有误');
  const offset = end.readUInt32LE(16);
  const size = end.readUInt32LE(12);
  const limit = zip.length - end.length;
  if (offset + size !== limit) throw new Error('采集助手安装包格式有误');
  return { end, offset, size, limit };
}

function* zipRecords(zip) {
  const { offset, limit } = directoryBounds(zip);
  for (let at = offset; at < limit;) {
    if (at + 46 > limit || zip.readUInt32LE(at) !== 0x02014b50) throw new Error('采集助手安装包目录有误');
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28);
    const next = nameEnd + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const address = zip.readUInt32LE(at + 42);
    if (next > limit || address + 30 > offset || zip.readUInt32LE(address) !== 0x04034b50 ||
      (zip.readUInt16LE(address + 6) & 8)) throw new Error('采集助手安装包条目有误');
    const afterName = address + 30 + zip.readUInt16LE(address + 26);
    const dataAt = afterName + zip.readUInt16LE(address + 28);
    const afterData = dataAt + zip.readUInt32LE(at + 20);
    if (afterData > offset) throw new Error('采集助手安装包条目不完整');
    yield {
      name: zip.toString('utf8', at + 46, nameEnd),
      local: zip.subarray(address, address + 30),
      central: zip.subarray(at, at + 46),
      extra: zip.subarray(afterName, dataAt),
      data: zip.subarray(dataAt, afterData),
      metadata: zip.subarray(nameEnd, next),
    };
    at = next;
  }
}

function relocate({ name, local, central, extra, data, metadata }, offset) {
  const path = Buffer.from(name, 'utf8');
  const localHeader = Buffer.from(local);
  const centralHeader = Buffer.from(central);
  localHeader.writeUInt16LE(path.length, 26);
  centralHeader.writeUInt16LE(path.length, 28);
  centralHeader.writeUInt32LE(offset, 42);
  return {
    local: Buffer.concat([localHeader, path, extra, data]),
    central: Buffer.concat([centralHeader, path, metadata]),
  };
}

export function appendZipEntries(zip, files) {
  const { end, offset, size } = directoryBounds(zip);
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

export function collectorPackageVersion(zip) {
  const required = new Set(['node.exe', 'archive/WeComArchive.exe', installerName, 'tools/install.ps1', 'app/assistant.mjs']);
  const names = new Set();
  let version;
  try {
    for (const { name, local, data } of zipRecords(zip)) {
      const key = name.toLowerCase();
      if (!key || names.has(key) || key === 'collector.json' || key === 'office-root.cer' ||
          /(^\/|:|\\|(^|\/)\.\.?($|\/)|\/$)/.test(name)) return;
      names.add(key);
      required.delete(name);
      if (name === 'version.txt') {
        if (local.readUInt16LE(8) !== 0 || data.length > 20) return;
        version = data.toString('utf8').trim();
      }
    }
  } catch { return; }
  return required.size === 0 ? version : undefined;
}

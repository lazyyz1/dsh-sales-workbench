import { createHash } from 'node:crypto';
import { createWriteStream, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isNewerVersion, maxPackageBytes, packageHashPattern } from './protocol.mjs';
import { verifyRelease } from './release-signature.mjs';

export async function stageUpdate({ root, version, release, releaseKey, download }) {
  if (!release || !isNewerVersion(release.version, version) || !packageHashPattern.test(release.sha256 || '')) return false;
  if (releaseKey && !verifyRelease(release, releaseKey)) throw new Error('采集助手更新签名校验失败');
  const temp = join(root, 'update.zip.partial');
  const marker = join(root, 'update.json.partial');
  const zip = join(root, 'update.zip');
  const hash = createHash('sha256');
  let size = 0;
  try {
    const response = await download(release.version);
    if (!response.ok || !response.body) throw new Error('更新下载失败');
    const verify = new Transform({
      transform(chunk, encoding, done) {
        size += chunk.length;
        if (size > maxPackageBytes) return done(new Error('更新包过大'));
        hash.update(chunk);
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(response.body), verify, createWriteStream(temp));
    if (hash.digest('hex') !== release.sha256) throw new Error('更新校验失败');
    renameSync(temp, zip);
    writeFileSync(marker, JSON.stringify(release), 'utf8');
    renameSync(marker, join(root, 'update.json'));
    return true;
  } finally {
    rmSync(temp, { force: true });
    rmSync(marker, { force: true });
  }
}

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { momentColumnFields, momentsFields } from '../mobile-client/src/draft-logic.js';

const root = new URL('../', import.meta.url);

test('朋友圈本地制图已下线：源码删除，两端构建清单不再引用', () => {
  assert.equal(existsSync(new URL('mobile-client/src/moment-card.js', root)), false);
  for (const file of ['sales-inbox/client-src/files.json', 'scripts/build-client.mjs', 'mobile-client/src/pages/moments.js']) {
    assert.doesNotMatch(readFileSync(new URL(file, root), 'utf8'), /moment-card/, file);
  }
});

test('旧辅助函数仍可导入，供旧部署包核对', () => {
  assert.deepEqual(momentColumnFields('daily', [], '', ''), { column: 'daily' });
  assert.equal(momentsFields('holiday', [], '', '').scene, 'holiday');
});

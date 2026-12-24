import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { readStandaloneRollout } from '../deploy/linux/standalone-rollout-file.mjs';

const inline = 'DSH_OFFICE_STANDALONE_ROLLOUT';
const file = inline + '_FILE';
const sample = { tenantId:'tenant-fixture', sales:['P-one'], boss:['P-two'] };
const json = JSON.stringify(sample);

function config(t) {
  const folder = mkdtempSync(join(tmpdir(), 'pilot-test-'));
  t.after(() => rmSync(folder, { recursive:true, force:true }));
  const path = join(folder, 'pilot.json');
  function publish(text) {
    writeFileSync(path + '.next', text, { mode:0o600 });
    renameSync(path + '.next', path);
  }
  return { path, publish, read:readStandaloneRollout({ [file]:path }) };
}

test('3C 只有未配置名单时才沿用原开关。冲突、相对路径、空值和错误名单均拒绝，不暴露内容', () => {
  assert.equal(readStandaloneRollout({}), undefined);
  assert.deepEqual(readStandaloneRollout({ [inline]:json })(), sample);
  for (const env of [{[inline]:''}, {[inline]:'null'}, {[inline]:'{"private-name":true}'},
    {[inline]:json,[file]:'x'}, {[file]:'pilot.json'}, {[inline]:json+' '.repeat(65536)}]) {
    const read = readStandaloneRollout(env);
    assert.throws(read, { message:'无法核对独立工作台灰度名单' });
  }
});

test('3C 替换同长度名单立即生效，名单不可变，移除配置信息后不复用缓存', t => {
  const { read, path, publish } = config(t);
  assert.throws(read);
  publish('\uFEFF'+json);
  const snapshot = read();
  assert.equal(read(), snapshot);
  assert.throws(() => snapshot.sales.push('P-outside'));
  publish('\uFEFF'+json.replace('P-one','P-new'));
  assert.deepEqual(read(), { ...sample, sales:['P-new'] });
  renameSync(path, path+'.old');
  assert.throws(read);
  publish(json);
  assert.deepEqual(read(), sample);
  for (const invalid of ['{', '{}', '[]', json + ' '.repeat(65536)]) {
    publish(invalid);
    assert.throws(read);
  }
  publish(JSON.stringify({tenantId:sample.tenantId}));
  assert.deepEqual(read(), {tenantId:sample.tenantId, sales:[], boss:[]});
});

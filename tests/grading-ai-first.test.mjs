import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { customerGradeOf } from '../sales-inbox/purchase-grading.mjs';
import { createBusinessProfile, defaultBusinessProfile, fixedGrading } from '../sales-inbox/business-profile.mjs';
import { createAiTableFill } from '../sales-inbox/ai-table-fill.mjs';

const item = (name, grade, extra = {}) => ({ id: name, name, candidate: { grade, reason: name + '的理由', evidence: [{ quote: name + '原话' }] }, effective: null, ...extra });

test('without a chosen product the customer grade is the highest AI grade and says which product', () => {
  const course = item('经营实操课', 'B'), board = item('私董会', 'A');
  const picked = customerGradeOf([course, board], null, null, '2026-12-01T10:00:00.000Z');
  assert.equal(picked.grade, 'A');
  assert.equal(picked.product, '私董会');
  assert.equal(picked.source, 'AI');
  assert.equal(picked.picked, true);
  assert.match(picked.reason, /私董会的理由；「私董会原话」/);
});

test('a manual decision wins over AI and is labelled as manual', () => {
  const course = item('经营实操课', 'B', { effective: { grade: 'C', source: 'manual', at: '2026-12-02T00:00:00.000Z', reason: '主管核实暂不需要' } });
  const board = item('私董会', 'A');
  const picked = customerGradeOf([course, board], course, null, null);
  assert.deepEqual([picked.grade, picked.source, picked.picked, picked.at], ['C', '人工', false, '2026-12-02T00:00:00.000Z']);
  const system = item('私董会', 'A', { effective: { grade: 'A', source: 'system', at: '2026-12-02T00:00:00.000Z' } });
  assert.equal(customerGradeOf([system], system, null, null).source, 'AI');
});

test('no product evidence falls back to the earlier grade, and nothing means no grade', () => {
  assert.equal(customerGradeOf([], null, { grade: 'B', locked: true, reason: '旧等级' }, null).grade, 'B');
  assert.equal(customerGradeOf([], null, null, null), null);
  assert.equal(customerGradeOf([item('私董会', '')], null, null, null), null);
});

test('the SABC standard cannot be changed from settings', () => {
  const store = new Map();
  const settings = { get: key => store.get(key), setMany: values => Object.entries(values).forEach(([k, v]) => store.set(k, v)) };
  const storage = { readOnly: false, transaction: fn => fn() };
  const profile = createBusinessProfile({ settings, storage, defaults: () => defaultBusinessProfile() });
  store.set('business_profile', { ...defaultBusinessProfile(), revision: 2, grading: { ruleVersion: 'custom', signals: { S: ['fit'], A: ['fit'], B: ['fit'], C: ['low'] } } });
  const current = createBusinessProfile({ settings, storage, defaults: () => defaultBusinessProfile() });
  assert.deepEqual(current.read().grading, fixedGrading());
  const saved = current.update({ action: 'save', revision: 2, profile: { grading: { ruleVersion: 'mine', signals: { S: ['fit'], A: ['fit'], B: ['fit'], C: ['low'] } } } });
  assert.deepEqual(saved.grading, fixedGrading());
  assert.ok(profile);
});

test('the customer table gets the grade, basis, source and time, and skips columns an older table lacks', async t => {
  const folder = mkdtempSync(join(tmpdir(), 'grading-ai-first-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const written = [];
  const columns = ['客户编号', '客户', '负责销售', '等级', '评级依据', '评级时间'];
  const app = { async authorized(path, options) {
    if (path.includes('/fields?')) return { data: { items: columns.map(field_name => ({ field_name })), has_more: false } };
    if (path.includes('/records/search?')) return { data: { items: [], has_more: false } };
    written.push(...options.payload.records);
    return { data: { records: options.payload.records.map((row, i) => ({ record_id: 'rec' + i, fields: row.fields })) } };
  } };
  const lead = { id: 'C-1', name: '客户', owner: { id: 'P-1', name: '甲' }, enteredAt: '2026-11-27T10:00:00+08:00' };
  const at = Date.parse('2026-11-27T18:30:00+08:00');
  const service = createAiTableFill({ folder, load: () => [lead], feishu: () => app, hasModel: () => false, now: () => at,
    analysis: { latest: () => null, rating: () => ({ items: [], customerGrade: { grade: 'A', product: '私董会', source: 'AI', picked: true,
      reason: '有需求并愿意看方案', at: '2026-11-27T09:00:00.000Z' } }) },
    readMessages: () => [{ direction: 'incoming', text: '私董会怎么报名？', at: new Date(at).toISOString() }],
    dateFor: () => '2026-11-27', timezoneClock: () => '18:30', logger: {}, settings: () => ({ base: 'b', table: 't', at: '18:30' }) });
  await service.run({ reason: 'test' });
  const fields = written.find(row => row.fields.评级依据)?.fields;
  assert.ok(fields, JSON.stringify(written));
  assert.equal(fields.等级, 'A');
  assert.match(fields.评级依据, /^［私董会］有需求并愿意看方案（聊了多个产品，按等级最高的算）$/);
  assert.equal(fields.评级时间, Date.parse('2026-11-27T09:00:00.000Z'));
  assert.equal('评级来源' in fields, false, 'a column the table does not have is skipped');
  assert.equal('一句话画像' in fields, false);
});

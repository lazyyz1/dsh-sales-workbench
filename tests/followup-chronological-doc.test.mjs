import assert from 'node:assert/strict';
import { test } from 'node:test';
import { updateChronologicalDoc } from '../sales-inbox/followup-chronological-doc.mjs';

test('chronological publication updates only the top overview, appends new entries and keeps the prior archive', async () => {
  const exampleNote = (group, at, text) => ({ selected: true, group, sourceVersion: group,
    at, channel: '企微', customer: [{ text }], sales: [], results: [], suggestion: '先核对客户使用人数' });
  const first = exampleNote('one', '2026-11-22T08:00:00+08:00', '我们想了解收费');
  const second = exampleNote('two', '2026-11-23T08:00:00+08:00', '请发合作方案');
  let doc = { revision_id: 3, content: '<title id="fixed">客户纪要</title><p id="human">旧档案和人工记录</p>' };
  const readDoc = () => doc;
  let counter = 0;
  const decorate = xml => xml.replace(/<(h1|p)\b(?=[> ])/g, (_match, tag) => '<' + tag + ' id="b' + ++counter + '"');
  const calls = [];
  async function update(current, command, position, xml) {
    calls.push(command);
    assert.equal(current.revision_id, doc.revision_id);
    const added = decorate(xml);
    const after = id => id === '0' ? doc.content.indexOf('</title>') + '</title>'.length :
      doc.content.indexOf('</p>', doc.content.indexOf('id="' + id + '"')) + '</p>'.length;
    if (command === 'block_replace') {
      const start = doc.content.lastIndexOf('<h1', doc.content.indexOf('id="' + position[1] + '"'));
      doc = { revision_id: doc.revision_id + 1, content: doc.content.slice(0, start) + added + doc.content.slice(after(position[3])) };
    } else {
      const place = after(position[1]);
      doc = { revision_id: doc.revision_id + 1, content: doc.content.slice(0, place) + added + doc.content.slice(place) };
    }
  }
  const args = { rowUrl: 'https://fixture.feishu.cn/base/baseFixture', progress: '正在核对合作方式',
    readDoc, update };
  const profile = { customerId: 'fix', name: '合成客户', owner: { name: '销售甲' },
    picture: { stage: '跟进中', fields: {}, purchases: [{ id: 'course', name: '课程', grade: 'B', restriction: 'open' }],
      activePurchaseId: 'course', contact: { canFollow: true } } };
  const one = { ...profile, notes: [first], version: 'a'.repeat(64) };
  const a = await updateChronologicalDoc({ ...args, doc, snapshot: one });
  assert.match(doc.content,/客户档案概览.*正式评级.*B 级.*跟进纪要.*我们想了解收费.*历史档案.*旧档案和人工记录/);
  assert.equal(calls.length,1);

  const two = { ...profile, notes: [first,second], version: 'b'.repeat(64) };
  const b = await updateChronologicalDoc({ ...args, doc, snapshot: two, overviewProof: a.overviewProof });
  assert.equal(calls.length,3);
  assert.match(doc.content,/我们想了解收费.*请发合作方案.*历史档案.*旧档案和人工记录/);
  assert.equal(doc.content.match(/我们想了解收费/g).length,1);
  assert.equal(doc.content.match(/客户档案概览/g).length,1);
  await updateChronologicalDoc({ ...args, doc, snapshot: two, overviewProof: b.overviewProof });
  assert.equal(calls.length,3);
  doc.content=doc.content.replace('B 级','人工改动');
  await assert.rejects(updateChronologicalDoc({ ...args, doc, snapshot: {...two,version:'c'.repeat(64)},
    overviewProof:b.overviewProof }), /人工修改/);
});

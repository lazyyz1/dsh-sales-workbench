import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const script = readFileSync(new URL('../boss-board/web-src/summary.js', import.meta.url), 'utf8');
const asOf = '2026-12-24T06:40:00.000Z';
const batch = {
  schemaVersion:1, status:'ok', date:'2026-12-23', asOf,
  window:{ start:'2026-12-22T14:00:00.000Z', end:'2026-12-23T14:00:00.000Z' },
  total:18, first:9, unknownFirst:2, followed:10, attemptOnly:2, noEvidence:5, timePending:1,
  actionable:3, restricted:2, closed:1, outOfPool:1, unassigned:1, transferred:4,
};

function node() {
  return {
    dataset:{}, children:[], text:'',
    set textContent(value) { this.text = value; this.children = []; },
    get textContent() { return this.text + this.children.map(child => child.textContent).join(''); },
    setAttribute(key, value) { this[key] = value; },
    addEventListener(key, fn) { this[key] = fn; },
    append(...items) { this.children.push(...items); },
    replaceChildren(...items) { this.children = items; },
  };
}

async function display(cohort, { status = 'ok', range = 'today' } = {}) {
  const ids = Object.fromEntries(['board','logout','status','period','refresh'].map(id => [id, node()]));
  const document = Object.assign(node(), {
    getElementById: id => ids[id], createElement: node,
    querySelectorAll: () => [{...node(), dataset:{range}}],
  });
  const sales = { department:'sales', status, cohort, metrics:[{metricId:'v2_new_customers', value:42}] };
  const data = { boardSummaryOnly:true, range, asOf, period:{from:'2026-12-24',to:'2026-12-24'}, departments:[sales] };
  const requests = [];
  runInNewContext(script, {
    document, window:node(), location:{search:'?range=' + range}, URLSearchParams, AbortController,
    setTimeout(){}, clearTimeout(){},
    fetch:async (path, options) => {
      requests.push([path, options.method]);
      return {ok:true, json:async () => data};
    },
  });
  await setImmediate();
  assert.deepEqual(requests, [['/api/boss-board/v1/summary?range=' + range, 'GET']]);
  return ids.board.textContent;
}

test('4A 同批进线跟踪只读上个完整业务日数字，按北京时间显示起止和核对时间', async () => {
  const text = await display({...batch, owner:'私密员工', reason:'私密原话', url:'https://private.invalid'});
  assert.match(text, /新增客户42位/);
  assert.match(text, /上个业务日进线.*18 位/);
  assert.match(text, /12\D+22\D+22:00.*12\D+23\D+22:00.*12\D+24\D+14:40/);
  assert.match(text, /有跟进依据10位仅尝试联系2位暂无跟进依据5位时间待核1位/);
  assert.match(text, /可复核 3 位/);
  assert.match(text, /首次新客 9 位/);
  assert.match(text, /首获待核 2 位/);
  assert.match(text, /已转交 4 位/);
  assert.doesNotMatch(text, /私密|private|%/);
});

test('4A 缺数、异常、部分与确实为零分开处理，不影响原汇总', async () => {
  const partial = await display({...batch, status:'partial'});
  assert.match(partial, /数据不全/);
  assert.match(partial, /有跟进依据10位/);
  const zero = Object.fromEntries(Object.entries(batch).map(([k,v]) => [k, k !== 'schemaVersion' && typeof v === 'number' ? 0 : v]));
  assert.match(await display(zero), /上个业务日进线.*0 位.*有跟进依据0位/);
  for (const sample of [{schemaVersion:1,status:'unavailable'}, {...batch, followed:0},
    {...batch, followed:null}, {...batch, actionable:-1}, {...batch, window:null}, {...batch, asOf:'无效时间'}]) {
    const text = await display(sample);
    assert.match(text, /新增客户42位/);
    assert.match(text, /上个业务日进线.*暂不可用/);
    assert.doesNotMatch(text, /有跟进依据|可复核/);
  }
});

test('4A 无此字段时保持原页，周月视图、未授权或延迟的部门不展示批次', async () => {
  const old = await display(undefined);
  assert.equal(await display(null), old);
  assert.doesNotMatch(old, /上个业务日进线/);
  for (const options of [{range:'week'}, {range:'month'}, {status:'forbidden'}, {status:'delayed'}]) {
    assert.doesNotMatch(await display(batch, options), /上个业务日进线|有跟进依据|可复核/);
  }
});

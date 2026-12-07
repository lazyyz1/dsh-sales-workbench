import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { CompanyError } from './contracts.mjs';
import { dailyTableColumns } from './work-journal-target.mjs';

const encoded = encodeURIComponent;
const remoteId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
const elements = content => [{ text_run: { content } }];
const textOf = block => (block?.text ?? block?.heading1)?.elements?.map(item => item.text_run?.content ?? '').join('');
const fail = (message, code = 'FEISHU_READBACK') => { throw new CompanyError(502, message, code); };
const conflict = message => { throw new CompanyError(409, message, 'FEISHU_CONFLICT'); };
const dataOf = result => result?.data ?? {};
// 飞书在结果为空时省略 items，只返回 has_more: false。
const itemsOf = page => Array.isArray(page?.items) ? page.items : page?.has_more === false && page.items === undefined ? [] : null;
function verifiedBeforeWrite(verify) {
  return verify && (() => {
    try { verify(); }
    catch (error) { throw Object.assign(error, { definitelyNotSent: true }); }
  });
}

// 参考旧 Work Pulse 的 feishu-client.mjs 和 feishu-archive.mjs，以及销售 versioned-upload.mjs。
// 在本地保存创建意图。请求结果不明时优先读回，已有的日期锚点保持不变。
export function createJournalFeishu({ api, target, receipts, now = Date.now }) {
  const months = receipts.collection('journal-wiki');
  const sections = receipts.collection('journal-sections');
  const rows = receipts.collection('journal-bitable');
  const { archive, dailyTable } = target;
  const nodes = '/wiki/v2/spaces/' + encoded(archive.spaceId) + '/nodes';
  const records = '/bitable/v1/apps/' + encoded(dailyTable.base) + '/tables/' + encoded(dailyTable.table);
  const docPath = id => '/docx/v1/documents/' + encoded(id);
  const docUrl = (node, block) => archive.origin + '/wiki/' + encoded(node) + '#' + encoded(block);
  const scope = JSON.stringify([target.tenantKey, archive.spaceId, archive.parentNodeToken]);
  const tableScope = JSON.stringify([target.tenantKey, dailyTable.base, dailyTable.table]);
  const call = async (path, options) => dataOf(await api.authorized(path, options));
  let schemaUntil = 0;

  async function pages(path, query = {}) {
    const items = [];
    const seen = new Set();
    let cursor;
    do {
      const params = new URLSearchParams({ ...query, ...(cursor && { page_token: cursor }) });
      const page = await call(path + '?' + params);
      const list = itemsOf(page);
      if (!list || page.has_more && (!page.page_token || seen.has(page.page_token))) {
        fail('飞书分页结果不完整');
      }
      items.push(...list);
      cursor = page.has_more ? page.page_token : null;
      if (cursor) seen.add(cursor);
    } while (cursor);
    return items;
  }

  async function verifyTarget() {
    if (now() < schemaUntil) return;
    if ((await call('/tenant/v2/tenant/query')).tenant?.tenant_key !== target.tenantKey) conflict('飞书应用所属租户与日报配置不同');
    const fields = new Map((await pages(records + '/fields', { page_size: '100' })).map(f => [f.field_name, f.type]));
    for (const [name, type] of Object.entries(dailyTableColumns)) {
      if (fields.get(name) !== type) conflict('全员日报表字段缺失或类型不符：' + name);
    }
    schemaUntil = now() + 60000;
  }

  async function ensureArchive(employee, month, { beforeWrite } = {}) {
    const key = JSON.stringify([scope, employee.personId, month]);
    const prior = months.get(key);
    if (prior?.nodeId) return prior;
    const parent = prior?.parent ?? (Object.hasOwn(archive.employeeParents, employee.feishuUserId)
      ? archive.employeeParents[employee.feishuUserId] : archive.parentNodeToken);
    const title = '工作档案 · ' + employee.personId + ' · ' + month;
    const candidates = (await pages(nodes, { parent_node_token: parent, page_size: '50' })).filter(node => node.title === title);
    if (candidates.length > 1 || candidates.length && !prior) conflict('存在未经当前写入账本认领的同名工作档案');
    let node = candidates[0];
    if (!node) {
      if (prior?.unknown) fail('月文档创建待飞书读回，请检查知识库同名节点', 'WIKI_CREATE_UNKNOWN');
      beforeWrite?.();
      months.set(key, { parent, unknown: true });
      try {
        node = (await call(nodes, { method: 'POST', preSend: verifiedBeforeWrite(beforeWrite), payload: {
          parent_node_token: parent, obj_type: 'docx', node_type: 'origin', title,
        } })).node;
      } catch (error) {
        if (error.definitelyNotSent) months.set(key, { parent, unknown: false });
        throw error;
      }
    }
    if (!remoteId(node?.node_token) || !remoteId(node?.obj_token) || node.obj_type !== 'docx') fail('飞书返回的月文档标识无效');
    const result = { nodeId: node.node_token, documentId: node.obj_token, parent };
    months.set(key, result);
    return result;
  }

  async function readDocument(id) {
    const revision = (await call(docPath(id))).document?.revision_id;
    if (!Number.isSafeInteger(revision)) fail('飞书文档缺少修订号');
    const blocks = await pages(docPath(id) + '/blocks', { page_size: '500', document_revision_id: revision });
    const indexed = new Map(blocks.map(block => [block.block_id, block]));
    const ids = indexed.get(id)?.children ?? [];
    if (!indexed.has(id) || !Array.isArray(ids) || ids.some(block => !indexed.has(block))) fail('飞书文档块不完整');
    return { revision, children: ids.map(block => indexed.get(block)) };
  }

  function locate(children, date, prior) {
    const indexes = children.flatMap((b, i) => b.block_type === 3 && textOf(b) === date ? [i] : []);
    if (indexes.length > 1) conflict('同一天出现多个日期分区');
    if (!indexes.length) {
      if (prior?.anchor) conflict('已发布日期锚点被移动或删除');
      return null;
    }
    if (!prior) conflict('日期分区不在当前写入账本中');
    const head = children[indexes[0]], body = children[indexes[0] + 1];
    if (!remoteId(head.block_id) || !remoteId(body?.block_id) || body.block_type !== 2 ||
        prior.anchor && (prior.anchor !== head.block_id || prior.body !== body.block_id)) conflict('日报锚点或正文块已改变');
    return { anchor: head.block_id, body: body.block_id, text: textOf(body) };
  }

  async function upsertSection(doc, date, content, { beforeWrite } = {}) {
    const { documentId, nodeId } = doc;
    const key = JSON.stringify([scope, documentId, date]);
    let prior = sections.get(key);
    const snapshot = await readDocument(documentId);
    const current = locate(snapshot.children, date, prior);
    if (current?.text !== content) {
      beforeWrite?.();
      const append = !current;
      const token = append && prior?.appendToken || randomUUID();
      const suffix = '?' + new URLSearchParams({ document_revision_id: snapshot.revision, client_token: token });
      if (append && !prior?.appendToken) {
        prior = { appendToken: token, content };
        sections.set(key, prior);
      }
      if (append) {
        // 有未确认的追加时复用原请求内容，确认后再提交新版本。
        await call(docPath(documentId) + '/blocks/' + encoded(documentId) + '/children' + suffix, {
          method: 'POST', preSend: verifiedBeforeWrite(beforeWrite), payload: { index: snapshot.children.length, children: [
            { block_type: 3, heading1: { elements: elements(date) } },
            { block_type: 2, text: { elements: elements(prior.content) } },
          ] },
        });
      } else {
        await call(docPath(documentId) + '/blocks/batch_update' + suffix, { method: 'PATCH', preSend: verifiedBeforeWrite(beforeWrite),
          payload: { requests: [{ block_id: current.body, update_text_elements: { elements: elements(content) } }] } });
      }
    }
    const confirmed = current?.text === content ? current : locate((await readDocument(documentId)).children, date, prior);
    if (!confirmed) fail('飞书尚未读回日报分区');
    if (confirmed.text !== content && (current || confirmed.text !== prior?.content)) fail('飞书日报正文读回不一致');
    sections.set(key, { anchor: confirmed.anchor, body: confirmed.body });
    if (confirmed.text !== content) return upsertSection(doc, date, content, { beforeWrite });
    return { ...doc, blockId: confirmed.anchor, url: docUrl(nodeId, confirmed.anchor) };
  }

  function normalized(name, value) {
    if (value == null) return dailyTableColumns[name] === 1 ? '' : null;
    if (dailyTableColumns[name] !== 1 || !Array.isArray(value)) return value;
    return value.map(fragment => fragment.text ?? '').join('');
  }

  async function findRow(syncKey, expected) {
    const fieldNames = Object.keys(expected);
    const found = await call(records + '/records/search?page_size=2', { method: 'POST', payload: {
      field_names: fieldNames,
      filter: { conjunction: 'and', conditions: [{ field_name: '同步键', operator: 'is', value: [syncKey] }] },
    } });
    const foundItems = itemsOf(found);
    if (!foundItems || typeof found.has_more !== 'boolean') fail('飞书查询结果不完整');
    if (found.has_more || foundItems.length > 1) conflict('全员日报表出现重复同步键');
    const row = foundItems[0];
    if (!row) return null;
    if (!remoteId(row.record_id) || normalized('同步键', row.fields?.同步键) !== syncKey) fail('飞书行与日报同步键不符');
    const matches = fieldNames.every(name => {
      const actual = normalized(name, row.fields[name]);
      const wanted = normalized(name, expected[name]);
      return dailyTableColumns[name] === 15 ? actual?.link === wanted?.link && actual?.text === wanted?.text
        : isDeepStrictEqual(actual, wanted);
    });
    return { recordId: row.record_id, matches };
  }

  async function upsertRow(syncKey, fields, { beforeWrite } = {}) {
    await verifyTarget();
    const expected = { ...fields, 同步键: syncKey };
    const key = JSON.stringify([tableScope, syncKey]);
    let prior = rows.get(key);
    const previous = await findRow(syncKey, expected);
    if (prior?.recordId && previous?.recordId !== prior.recordId) conflict('全员日报表已确认的行缺失或变化');
    if (previous?.matches) {
      rows.set(key, { recordId: previous.recordId });
      return { recordId: previous.recordId };
    }
    beforeWrite?.();
    if (!previous && !prior?.token) {
      prior = { token: randomUUID(), submittedAt: now(), fields: expected };
      rows.set(key, prior);
    }
    if (!previous && now() - prior.submittedAt >= 60 * 60000) fail('未确认的表行创建超过重试窗口', 'ROW_CREATE_UNKNOWN');
    const sent = previous ? expected : prior.fields;
    try {
      await call(records + '/records' + (previous ? '/' + encoded(previous.recordId) : '?client_token=' + encoded(prior.token)),
        { method: previous ? 'PUT' : 'POST', preSend: verifiedBeforeWrite(beforeWrite), payload: { fields: sent } });
    } catch (error) {
      if (!previous && error.definitelyNotSent) rows.set(key, null);
      const recovered = await findRow(syncKey, sent).catch(() => null);
      if (!recovered?.matches) throw error;
    }
    const verified = await findRow(syncKey, sent);
    if (!verified?.matches || previous && verified.recordId !== previous.recordId) fail('飞书表行写入后读回不一致');
    rows.set(key, { recordId: verified.recordId });
    if (!isDeepStrictEqual(sent, expected)) return upsertRow(syncKey, fields, { beforeWrite });
    return { recordId: verified.recordId };
  }

  return { verifyTarget, ensureArchive, upsertSection, upsertRow };
}

import { fail } from './db.mjs';

const enc = encodeURIComponent;
const types = { text: 1, number: 2, datetime: 5, url: 15 };
export function createFeishuClient(config) {
  const cache = new Map();
  return {
    forTenant(tenant) {
      const credentials = config.feishu?.tenants?.[tenant] ?? (config.tenantId === tenant ? config.feishu : null);
      if (!credentials?.appId || !credentials.appSecret) return null;
      async function call(path, method = 'GET', payload, token) {
        const response = await fetch('https://open.feishu.cn/open-apis' + path, {
          method,
          redirect: 'error',
          signal: AbortSignal.timeout(20000),
          headers: { 'Content-Type': 'application/json', ...(token && { Authorization: 'Bearer ' + token }) },
          body: payload === undefined ? undefined : JSON.stringify(payload),
        });
        if (!response.ok) fail(response.status === 409 ? 409 : 502, 'FEISHU_HTTP_ERROR');
        const result = await response.json();
        if (result.code !== 0) fail(502, 'FEISHU_REJECTED_REQUEST');
        return result;
      }
      async function data(path, method, payload) {
        let access = cache.get(tenant);
        if (!access || access.until <= Date.now()) {
          const auth = await call('/auth/v3/tenant_access_token/internal', 'POST', {
            app_id: credentials.appId,
            app_secret: credentials.appSecret,
          });
          if (!auth.tenant_access_token) fail(502, 'FEISHU_TOKEN_UNAVAILABLE');
          access = { token: auth.tenant_access_token, until: Date.now() + Math.max(0, auth.expire - 60) * 1000 };
          cache.set(tenant, access);
        }
        return (await call(path, method, payload, access.token)).data;
      }
      async function pages(path, query = {}) {
        const items = [],
          seen = new Set();
        let token = '';
        do {
          const p = await data(path + '?' + new URLSearchParams({ ...query, ...(token && { page_token: token }) }));
          if (!Array.isArray(p.items)) fail(502, 'INCOMPLETE_FEISHU_PAGE');
          items.push(...p.items);
          token = p.has_more ? p.page_token : '';
          if (p.has_more && (!token || seen.has(token))) fail(502, 'INCOMPLETE_FEISHU_PAGE');
          seen.add(token);
        } while (token);
        return items;
      }
      const wiki = (space) => '/wiki/v2/spaces/' + enc(space) + '/nodes',
        doc = (id) => '/docx/v1/documents/' + enc(id);
      const query = (rev, token) => '?' + new URLSearchParams({ document_revision_id: rev, client_token: token });
      const elements = (content) =>
        (content ? content.split(/(https:\/\/[^\s]+)/g).filter(Boolean) : ['']).map((text) => ({
          text_run: {
            content: text,
            ...(text.startsWith('https://') && { text_element_style: { link: { url: text } } }),
          },
        }));
      const tables = (app) => '/bitable/v1/apps/' + enc(app) + '/tables';
      return {
        children: (s, parent) => pages(wiki(s), { parent_node_token: parent }),
        create: async (s, parent, title) =>
          (await data(wiki(s), 'POST', { parent_node_token: parent, obj_type: 'docx', node_type: 'origin', title }))
            .node,
        async readDoc(id) {
          const revision = (await data(doc(id))).document?.revision_id;
          if (!Number.isInteger(revision)) fail(502, 'INVALID_DOC_REVISION');
          const blocks = await pages(doc(id) + '/blocks', { page_size: '500', document_revision_id: revision });
          const byId = new Map(blocks.map((b) => [b.block_id, b]));
          const root = byId.get(id);
          if (!root) fail(502, 'MISSING_DOCUMENT_ROOT');
          const order = new Map((root.children ?? []).map((x, i) => [x, i]));
          return {
            revision,
            blocks: blocks
              .filter((b) => b !== root)
              .sort((a, b) => (order.get(a.block_id) ?? Infinity) - (order.get(b.block_id) ?? Infinity))
              .map((b) => ({
                id: b.block_id,
                parent: b.parent_id,
                text: b.text?.elements?.map((e) => e.text_run?.content ?? '').join('') ?? '',
                style: [
                  b.block_type,
                  b.text?.style,
                  b.text?.elements?.map((e) => e.text_run?.text_element_style ?? null),
                ],
              })),
          };
        },
        append: (id, rev, token, lines, index) =>
          data(doc(id) + '/blocks/' + enc(id) + '/children' + query(rev, token), 'POST', {
            index,
            children: lines.map((content) => ({ block_type: 2, text: { elements: elements(content) } })),
          }),
        patch: (id, rev, token, changes) =>
          data(doc(id) + '/blocks/batch_update' + query(rev, token), 'PATCH', {
            requests: changes.map((c) => ({ block_id: c.id, update_text_elements: { elements: elements(c.text) } })),
          }),
        async provisionTable({ appToken, tableId, name, fields, checkBinding }) {
          const path = tables(appToken),
            definitions = Object.entries(fields).map(([field_name, type]) => ({ field_name, type: types[type] }));
          if (!tableId) {
            const candidates = (await pages(path)).filter((t) => t.name === name);
            if (candidates.length > 1) fail(409, 'AMBIGUOUS_TABLE');
            tableId =
              candidates[0]?.table_id ??
              (await data(path, 'POST', { table: { name, default_view_name: '全部', fields: definitions } })).table_id;
          }
          if (!tableId) fail(502, 'MISSING_TABLE_ID');
          checkBinding(tableId);
          const fieldPath = path + '/' + enc(tableId) + '/fields',
            existing = await pages(fieldPath);
          for (const f of definitions) {
            const old = existing.find((x) => x.field_name === f.field_name);
            if (old && old.type !== f.type) fail(409, 'BITABLE_FIELD_TYPE_CONFLICT');
            if (!old) await data(fieldPath, 'POST', f);
          }
          return { tableId };
        },
        async upsertRow({ appToken, tableId, syncKey, fields, clientToken }) {
          const path = tables(appToken) + '/' + enc(tableId) + '/records';
          const find = async () => {
            const found = await data(path + '/search?page_size=2', 'POST', {
              field_names: ['同步键'],
              filter: { conjunction: 'and', conditions: [{ field_name: '同步键', operator: 'is', value: [syncKey] }] },
            });
            if (!Array.isArray(found.items) || found.has_more || found.items.length > 1)
              fail(409, 'AMBIGUOUS_BITABLE_ROW');
            return found.items[0]?.record_id;
          };
          const previous = await find();
          const createPath = clientToken ? path + '?client_token=' + enc(clientToken) : path;
          const response = await data(previous ? path + '/' + enc(previous) : createPath, previous ? 'PUT' : 'POST', {
            fields,
          });
          const recordId = response.record?.record_id;
          if (!recordId || (previous && previous !== recordId) || (await find()) !== recordId)
            fail(502, 'ROW_READBACK_FAILED');
          return { recordId };
        },
      };
    },
  };
}

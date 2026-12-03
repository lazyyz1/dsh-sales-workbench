import { randomUUID } from 'node:crypto';
import { DEPARTMENT_BITABLE_BASE_FIELDS, DEPARTMENTS } from '../contracts/protocol.mjs';
import { ensureDepartments, fail, hash, iso, startOfBusinessDay } from './db.mjs';
import { dayKey } from './report-engine.mjs';

const digest = (x) => hash(JSON.stringify(x));
const blockDigest = (blocks) => digest(blocks.map((b) => [b.text, b.style ?? null]));
const check = (condition, code = 'ARCHIVE_NEEDS_REVIEW') => {
  if (!condition) fail(409, code);
};
const roots = (doc, id) => doc.blocks.filter((b) => !b.parent || b.parent === id);
const partsOf = (text) => text.match(/[\s\S]{1,1500}/gu) ?? [''];
export function createArchive({ store, now, config, feishuApi, salesBridge, busyDays }) {
  const { one, all, run, transaction } = store,
    archiveLocks = new Map();
  const timestamp = () => iso(now());
  const apiFor = (t) => feishuApi?.forTenant?.(t) ?? feishuApi;
  const capacity = config.archiveBlockLimit ?? 3500;
  async function serialized(key, fn) {
    const prev = archiveLocks.get(key);
    const job = (prev ?? Promise.resolve()).catch(() => {}).then(fn);
    archiveLocks.set(key, job);
    try {
      return await job;
    } finally {
      if (archiveLocks.get(key) === job) archiveLocks.delete(key);
    }
  }
  const target = (t, id) =>
    one('SELECT * FROM wp_department_targets WHERE tenant_id=? AND department_id=?', t, id) ??
    fail(404, 'DEPARTMENT_NOT_FOUND');
  async function provision(t, id, input) {
    if (!DEPARTMENTS.some((d) => d.id === id)) fail(400, 'INVALID_DEPARTMENT');
    ensureDepartments(store, t, timestamp());
    return serialized('provision', async () => {
      const d = target(t, id);
      const base = input.bitableAppToken ?? d.bitable_app_token;
      let table = input.bitableTableId ?? d.bitable_table_id;
      const space = input.wikiSpaceId ?? d.wiki_space_id,
        parent = input.wikiParentNode ?? d.wiki_parent_node;
      if (!space || !parent) fail(400, 'WIKI_TARGET_REQUIRED');
      const zone = input.timezone ?? d.timezone,
        cutoff = input.dailyCutoff ?? d.daily_cutoff;
      try {
        new Intl.DateTimeFormat('en', { timeZone: zone });
      } catch {
        fail(400, 'INVALID_TIMEZONE');
      }
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(cutoff)) fail(400, 'INVALID_CUTOFF');
      if (d.uses_sales_daily_attach && (input.bitableTableId || input.bitableAppToken))
        fail(400, 'SALES_BRIDGE_OWNS_TABLE');
      const unique = (candidate = table) =>
        check(
          !one(
            `SELECT 1 FROM wp_department_targets WHERE bitable_app_token=? AND bitable_table_id=?
        AND NOT (tenant_id=? AND department_id=?)`,
            base,
            candidate,
            t,
            id,
          ),
          'TABLE_ALREADY_BOUND',
        );
      if (!d.uses_sales_daily_attach) {
        if (!base) fail(400, 'BITABLE_APP_REQUIRED');
        if (table) unique();
        const api = apiFor(t);
        if (!api?.provisionTable) fail(503, 'BITABLE_UNCONFIGURED');
        const result = await api.provisionTable({
          tenantId: t,
          departmentId: id,
          appToken: base,
          tableId: table,
          name: d.department_name,
          fields: DEPARTMENT_BITABLE_BASE_FIELDS,
          checkBinding: unique,
        });
        if (!result?.tableId || (table && result.tableId !== table)) fail(502, 'TABLE_PROVISION_FAILED');
        table = result.tableId;
        unique();
      }
      run(
        `UPDATE wp_department_targets SET wiki_space_id=?,wiki_parent_node=?,bitable_app_token=?,bitable_table_id=?,timezone=?,
        daily_cutoff=?,config_version=config_version+1,updated_at=? WHERE tenant_id=? AND department_id=?`,
        space,
        parent,
        base,
        table,
        zone,
        cutoff,
        timestamp(),
        t,
        id,
      );
      return {
        departmentId: id,
        bitableAppToken: base,
        bitableTableId: table,
        wikiSpaceId: space,
        wikiParentNode: parent,
      };
    });
  }
  function step(r, key, kind, intent) {
    const id = digest(key);
    run(
      `INSERT OR IGNORE INTO wp_publish_steps VALUES(?,?,?,?,?,?,'pending','',?)`,
      id,
      r.tenant_id,
      r.id,
      kind,
      randomUUID(),
      JSON.stringify(intent),
      timestamp(),
    );
    return one('SELECT * FROM wp_publish_steps WHERE step_id=?', id);
  }
  function confirm(s, remote) {
    run(
      "UPDATE wp_publish_steps SET state='confirmed',remote_id=?,updated_at=? WHERE step_id=?",
      JSON.stringify(remote),
      timestamp(),
      s.step_id,
    );
  }
  const sections = (id) => all('SELECT * FROM wp_day_sections WHERE archive_id=? ORDER BY business_date DESC', id);
  async function ensurePart(api, r, d, a, n) {
    let part = one('SELECT * FROM wp_archive_parts WHERE archive_id=? AND part_no=?', a.archive_id, n);
    if (part) return part;
    const title = [r.person_id, a.month_key, '工作档案', ...(n === 1 ? [] : ['续篇 ' + n])].join(' · ');
    const parent = n === 1 ? d.wiki_parent_node : a.root_node_token,
      space = d.wiki_space_id;
    check(parent && space, 'WIKI_TARGET_REQUIRED');
    const s = step(r, ['part', a.archive_id, n], 'wiki_node', { parent, space, title });
    const candidates = (await api.children(space, parent)).filter((x) => x.title === title);
    check(candidates.length <= 1 && (!candidates.length || s.state === 'unknown'), 'WIKI_NODE_CONFLICT');
    let node = candidates[0];
    if (!node) {
      check(s.state !== 'unknown', 'WIKI_CREATE_UNCERTAIN');
      run("UPDATE wp_publish_steps SET state='unknown' WHERE step_id=?", s.step_id);
      node = await api.create(space, parent, title);
    }
    check(
      node?.obj_type === 'docx' &&
        node.obj_token &&
        node.node_token &&
        node.parent_node_token === parent &&
        String(node.space_id) === space,
    );
    const url = (config.feishuOrigin ?? 'https://www.feishu.cn') + '/wiki/' + encodeURIComponent(node.node_token);
    transaction(() => {
      run(
        `INSERT INTO wp_archive_parts(part_id,archive_id,part_no,node_token,document_id,url,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?)`,
        randomUUID(),
        a.archive_id,
        n,
        node.node_token,
        node.obj_token,
        url,
        timestamp(),
        timestamp(),
      );
      if (n === 1)
        run(
          'UPDATE wp_archives SET root_node_token=?,root_document_id=?,root_url=?,updated_at=? WHERE archive_id=?',
          node.node_token,
          node.obj_token,
          url,
          timestamp(),
          a.archive_id,
        );
      confirm(s, node.obj_token);
    });
    return one('SELECT * FROM wp_archive_parts WHERE archive_id=? AND part_no=?', a.archive_id, n);
  }
  // Persist the operation before I/O. Recover by returned IDs or the exact insert between known neighbors.
  async function append(api, r, part, doc, key, index, lines) {
    const id = part.document_id,
      blocks = roots(doc, id);
    const s = step(r, key, 'append', {
      documentId: id,
      lines,
      index,
      revision: doc.revision,
      before: blocks[index - 1]?.id,
      after: blocks[index]?.id,
    });
    const intent = JSON.parse(s.intent_json);
    check(intent.documentId === id && digest(intent.lines) === digest(lines));
    function locate(snapshot) {
      const list = roots(snapshot, id);
      const left = intent.before ? list.findIndex((b) => b.id === intent.before) : -1,
        right = intent.after ? list.findIndex((b) => b.id === intent.after) : list.length;
      if ((intent.before && left < 0) || right <= left) return null;
      const window = list.slice(left + 1, right);
      if (s.remote_id) {
        const ids = JSON.parse(s.remote_id);
        const selected = new Set(ids),
          found = window.filter((b) => selected.has(b.id));
        return found.length === lines.length && found.every((b, i) => b.id === ids[i] && b.text === lines[i])
          ? ids
          : null;
      }
      return window.length === lines.length && window.every((b, i) => b.text === lines[i])
        ? window.map((b) => b.id)
        : null;
    }
    let ids = s.state !== 'pending' && locate(doc);
    if (!ids) {
      check(doc.revision === intent.revision && s.state !== 'confirmed', 'APPEND_OUTCOME_UNCERTAIN');
      run("UPDATE wp_publish_steps SET state='unknown' WHERE step_id=?", s.step_id);
      const response = await api.append(id, doc.revision, s.client_token, lines, intent.index);
      const returned = response?.children?.map((b) => b.block_id);
      if (returned?.length) {
        s.remote_id = JSON.stringify(returned);
        run('UPDATE wp_publish_steps SET remote_id=? WHERE step_id=?', s.remote_id, s.step_id);
      }
      doc = await api.readDoc(id);
      ids = locate(doc);
    }
    check(ids, 'DOC_READBACK_FAILED');
    confirm(s, ids);
    return { doc, ids };
  }
  async function patch(api, r, part, doc, key, changes) {
    if (!changes.length) return doc;
    const s = step(r, key, 'patch', { changes, revision: doc.revision });
    await api.patch(part.document_id, doc.revision, s.client_token, changes);
    const read = await api.readDoc(part.document_id);
    check(
      changes.every((c) => roots(read, part.document_id).some((b) => b.id === c.id && b.text === c.text)),
      'DOC_READBACK_FAILED',
    );
    confirm(
      s,
      changes.map((c) => c.id),
    );
    return read;
  }
  async function writeDay(api, r, d) {
    const month = r.from_date.slice(0, 7);
    run(
      `INSERT OR IGNORE INTO wp_archives(archive_id,tenant_id,person_id,month_key,department_id,wiki_space_id,created_at,updated_at)
      VALUES(?,?,?,?,?,?,?,?)`,
      randomUUID(),
      r.tenant_id,
      r.person_id,
      month,
      d.department_id,
      d.wiki_space_id,
      timestamp(),
      timestamp(),
    );
    const a = one(
      'SELECT * FROM wp_archives WHERE tenant_id=? AND person_id=? AND month_key=?',
      r.tenant_id,
      r.person_id,
      month,
    );
    check(a.department_id === d.department_id && a.wiki_space_id === d.wiki_space_id, 'ARCHIVE_TARGET_CHANGED');
    const root = await ensurePart(api, r, d, a, 1);
    a.root_node_token = root.node_token;
    const ledger = sections(a.archive_id),
      old = ledger.find((x) => x.business_date === r.from_date);
    const lines = [r.from_date, ...partsOf(r.markdown)];
    const indexKey = 'archive-index:' + a.archive_id;
    let index = JSON.parse(one('SELECT value FROM wp_schema_meta WHERE key=?', indexKey)?.value ?? 'null');
    let rootDoc = await api.readDoc(root.document_id);
    if (!index) {
      const init = await append(api, r, root, rootDoc, ['index', a.archive_id], 0, ['工作档案目录']);
      index = { id: init.ids[0], text: '工作档案目录' };
      rootDoc = init.doc;
      run('INSERT INTO wp_schema_meta VALUES(?,?)', indexKey, JSON.stringify(index));
    }
    const indexBlock = roots(rootDoc, root.document_id).find((b) => b.id === index.id);
    check(indexBlock, 'INDEX_ANCHOR_MISSING');
    const indexText = (rows) => ['工作档案目录', ...rows.map((x) => x.business_date + ' ' + x.section_url)].join('\n');
    check(indexBlock.text === index.text || indexBlock.text === indexText(ledger), 'INDEX_MANUALLY_CHANGED');
    // Keep the destination across a lost append response, even when the append filled the part.
    const placementKey = ['day-placement', a.archive_id, r.from_date];
    let placement = one('SELECT * FROM wp_publish_steps WHERE step_id=?', digest(placementKey));
    const saved = placement && JSON.parse(placement.intent_json);
    if (!old && saved)
      check(saved.reportId === r.id && saved.revision === r.current_revision, 'DAY_PLACEMENT_UNCERTAIN');
    let n =
      old?.part_no ??
      saved?.partNo ??
      one('SELECT MAX(part_no) AS n FROM wp_archive_parts WHERE archive_id=?', a.archive_id).n;
    let part = await ensurePart(api, r, d, a, n),
      doc = n === 1 ? rootDoc : await api.readDoc(part.document_id);
    if (!old && !placement && doc.blocks.length + lines.length > capacity) {
      if (lines.length > capacity) fail(409, 'SECTION_EXCEEDS_PART_CAPACITY');
      part = await ensurePart(api, r, d, a, ++n);
      doc = await api.readDoc(part.document_id);
    }
    if (!old && !placement)
      placement = step(r, placementKey, 'day_placement', { reportId: r.id, revision: r.current_revision, partNo: n });
    const blocks = roots(doc, part.document_id);
    let prev = -1;
    for (const other of ledger.filter((x) => x.part_no === n)) {
      const i = blocks.findIndex((b) => b.id === other.heading_block_id && b.text === other.business_date);
      check(i > prev, 'DAY_ANCHOR_MOVED');
      prev = i;
    }
    const op = ['section', a.archive_id, r.from_date, r.id, r.current_revision],
      otherDays = ledger.filter((x) => x.part_no === n && x.business_date < r.from_date);
    const nextHeading = otherDays[0]?.heading_block_id;
    let ids;
    if (old) {
      ids = JSON.parse(old.owned_block_ids_json);
      const owned = ids.map((id) => blocks.find((b) => b.id === id));
      check(owned.every(Boolean) && ids[0] === old.heading_block_id, 'OWNED_BLOCK_MISSING');
      const bound = nextHeading ? blocks.findIndex((b) => b.id === nextHeading) : blocks.length;
      check(
        owned.every((b, i) => blocks.indexOf(b) < bound && (!i || blocks.indexOf(b) > blocks.indexOf(owned[i - 1]))),
        'OWNED_BLOCK_MOVED',
      );
      // A shorter revision clears the surplus owned text blocks, leaving all neighboring manual IDs intact.
      while (lines.length < ids.length) lines.push('');
      const currentTexts = owned.map((b) => b.text),
        desired = lines.slice(0, ids.length);
      if (blockDigest(owned) !== old.content_hash) {
        const pending = one('SELECT intent_json FROM wp_publish_steps WHERE step_id=?', digest([...op, 'patch']));
        const base = pending && JSON.parse(pending.intent_json).revision;
        check(
          pending && old.remote_revision <= base && base < doc.revision && digest(currentTexts) === digest(desired),
          'OWNED_CONTENT_CHANGED',
        );
      }
      const changes = ids.flatMap((id, i) => (currentTexts[i] === desired[i] ? [] : [{ id, text: desired[i] }]));
      doc = await patch(api, r, part, doc, [...op, 'patch'], changes);
      if (lines.length > ids.length) {
        const index = roots(doc, part.document_id).findIndex((b) => b.id === ids.at(-1)) + 1;
        const added = await append(api, r, part, doc, [...op, 'extend'], index, lines.slice(ids.length));
        doc = added.doc;
        ids.push(...added.ids);
      }
    } else {
      const index = nextHeading ? blocks.findIndex((b) => b.id === nextHeading) : blocks.length;
      const added = await append(api, r, part, doc, op, index, lines);
      doc = added.doc;
      ids = added.ids;
    }
    doc = await api.readDoc(part.document_id);
    const verified = roots(doc, part.document_id),
      selected = new Set(ids),
      found = verified.filter((b) => selected.has(b.id));
    check(
      found.length === ids.length && found.every((b, i) => b.id === ids[i] && b.text === lines[i]),
      'DOC_READBACK_FAILED',
    );
    const url = part.url + '#' + ids[0];
    run(
      `INSERT INTO wp_day_sections VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(archive_id,business_date) DO UPDATE SET
      owned_block_ids_json=excluded.owned_block_ids_json,content_hash=excluded.content_hash,remote_revision=excluded.remote_revision,
      section_url=excluded.section_url,status=excluded.status,updated_at=excluded.updated_at`,
      a.archive_id,
      r.from_date,
      n,
      ids[0],
      JSON.stringify(ids),
      blockDigest(found),
      doc.revision,
      url,
      'verified',
      timestamp(),
    );
    if (placement && placement.state !== 'confirmed') confirm(placement, ids[0]);
    run(
      'UPDATE wp_archive_parts SET block_count=?,remote_revision=?,updated_at=? WHERE part_id=?',
      doc.blocks.length,
      doc.revision,
      timestamp(),
      part.part_id,
    );
    const text = indexText(sections(a.archive_id));
    rootDoc = await api.readDoc(root.document_id);
    const current = roots(rootDoc, root.document_id).find((b) => b.id === index.id)?.text;
    check(current === index.text || current === text, 'INDEX_MANUALLY_CHANGED');
    if (current !== text)
      await patch(api, r, root, rootDoc, ['index-update', a.archive_id, digest(text)], [{ id: index.id, text }]);
    run('UPDATE wp_schema_meta SET value=? WHERE key=?', JSON.stringify({ id: index.id, text }), indexKey);
    return url;
  }
  async function publish(t, p, id) {
    const initial =
      one('SELECT * FROM wp_reports WHERE tenant_id=? AND person_id=? AND id=?', t, p, id) ??
      fail(404, 'REPORT_NOT_FOUND');
    return serialized(JSON.stringify([t, p, initial.from_date.slice(0, 7)]), async () => {
      const r = one('SELECT * FROM wp_reports WHERE id=?', id),
        key = dayKey(t, p, r.from_date);
      check(r.is_official_daily && !r.withdrawn_at, 'OFFICIAL_DAILY_REQUIRED');
      const d = target(t, r.department_id),
        api = apiFor(t);
      if (!api?.readDoc || !d.wiki_parent_node) fail(503, 'ARCHIVE_UNCONFIGURED');
      busyDays.add(key);
      let verified = false;
      try {
        const url = await writeDay(api, r, d);
        run(
          "UPDATE wp_reports SET doc_status='doc_verified',feishu_doc_url=?,row_status='row_pending' WHERE id=?",
          url,
          id,
        );
        verified = true;
        const metrics = JSON.parse(r.metrics_json),
          syncKey = digest([t, d.department_id, p, r.from_date]);
        const fields = {
          同步键: syncKey,
          日期: startOfBusinessDay(r.from_date, d.timezone),
          姓名: one('SELECT display_name FROM wp_profiles WHERE tenant_id=? AND person_id=?', t, p).display_name,
          有效办公时长: metrics.activeSeconds,
          空闲时长: metrics.idleSeconds,
          最长连续专注分钟: metrics.longestFocusSeconds / 60,
          主要工作分类: metrics.primaryCategory,
          核心产出摘要: r.headline_summary,
          工作详报: { link: url, text: '工作详报' },
          数据状态: '已核验',
        };
        const prior = one(
          `SELECT * FROM wp_row_receipts WHERE tenant_id=? AND department_id=? AND person_id=? AND business_date=?`,
          t,
          d.department_id,
          p,
          r.from_date,
        );
        const payloadHash = digest([fields, d.bitable_app_token, d.bitable_table_id, id, r.current_revision]);
        let recordId = prior?.record_id;
        if (prior?.payload_hash !== payloadHash || prior.state !== 'synced') {
          const input = {
            tenantId: t,
            departmentId: d.department_id,
            personId: p,
            businessDate: r.from_date,
            reportId: id,
            revision: r.current_revision,
            syncKey,
            docUrl: url,
            activeSeconds: metrics.activeSeconds,
            headline: r.headline_summary,
          };
          let result;
          const rowStep = step(r, ['row', syncKey, d.bitable_app_token, d.bitable_table_id, payloadHash], 'daily_row', {
            syncKey,
            revision: r.current_revision,
          });
          input.clientToken = rowStep.client_token;
          if (d.uses_sales_daily_attach) {
            if (!salesBridge?.attachDaily) fail(503, 'SALES_BRIDGE_UNAVAILABLE');
            result = await salesBridge.attachDaily(input);
          } else {
            if (!d.bitable_app_token || !d.bitable_table_id || !api.upsertRow) fail(503, 'BITABLE_UNCONFIGURED');
            result = await api.upsertRow({
              ...input,
              appToken: d.bitable_app_token,
              tableId: d.bitable_table_id,
              fields,
            });
          }
          if (result?.ok === false || !(result?.recordId || (d.uses_sales_daily_attach && result?.ok === true)))
            fail(502, 'ROW_UNCONFIRMED');
          recordId = result.recordId ?? '';
          confirm(rowStep, recordId);
          run(
            `INSERT INTO wp_row_receipts VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET record_id=excluded.record_id,
            payload_hash=excluded.payload_hash,report_revision=excluded.report_revision,state='synced',updated_at=excluded.updated_at`,
            t,
            d.department_id,
            p,
            r.from_date,
            syncKey,
            recordId,
            payloadHash,
            r.current_revision,
            'synced',
            timestamp(),
          );
        }
        run("UPDATE wp_reports SET row_status='synced',feishu_record_id=? WHERE id=?", recordId, id);
        return {
          reportId: id,
          revision: r.current_revision,
          docStatus: 'doc_verified',
          rowStatus: 'synced',
          docUrl: url,
          recordId,
        };
      } catch (e) {
        if (!verified) {
          const status = e.status === 409 ? 'needs_review' : 'unknown';
          run("UPDATE wp_reports SET doc_status=?,row_status='pending' WHERE id=?", status, id);
          run(
            `UPDATE wp_day_sections SET status=? WHERE business_date=? AND archive_id IN
            (SELECT archive_id FROM wp_archives WHERE tenant_id=? AND person_id=? AND month_key=?)`,
            status,
            r.from_date,
            t,
            p,
            r.from_date.slice(0, 7),
          );
        }
        throw e;
      } finally {
        busyDays.delete(key);
      }
    });
  }
  return { provision, publish, drain: () => Promise.allSettled(archiveLocks.values()) };
}

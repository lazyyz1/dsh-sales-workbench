import { randomUUID } from 'node:crypto';
import { contextHash } from './customer-ai-context.mjs';
import { RequestError } from './core/request-error.mjs';
import { buildRichMemoUnitBlocks, buildRichOverviewBlocks, buildRichTodoAndLinksBlocks, richSectionHeadings } from './followup-minutes-renderer.mjs';
import { redactFollowupText } from './sales-grading.mjs';
import { dateInTimezone } from './business-clock.mjs';
import { renderFollowupGraphics } from './followup-graphics.mjs';

export const sections = ['AI 概览', '跟进纪要', '人工备注'];
const memoSections = ['跟进纪要（续篇）', '人工备注'];
const requireDoc = (ok, message) => { if (!ok) throw new RequestError(409, message); };
const equal = (a, b) => contextHash(a) === contextHash(b);
const proof = block => ({ id: block.id, text: block.text, style: block.style, type: block.type });
const batchSize = 40;
const order = (doc, id) => doc.blocks.filter(block => block.parent === id);

export function splitFollowupField(value) {
  const parts = [];
  for (const line of redactFollowupText(value, Infinity).split(/\r\n|\r|\n/)) {
    let part = '';
    for (const char of line) {
      if (part.length + char.length > 1200) {
        parts.push(part);
        part = '';
      }
      part += char;
    }
    if (part) parts.push(part);
  }
  return parts;
}

export function createDocxLedger({ storage, safeCapacity = 3500, now = Date.now }) {
  const bindings = storage.doc('customer-followup-bindings');
  const receipts = storage.doc('customer-followup-memo-receipts');
  const backups = storage.doc('customer-followup-overview-backups');
  const date = () => new Date(now()).toISOString();

  return async function publish({ key, binding, api, target, op, overview, units, active, decision, reportConflict, beforePageWrite }) {
    const ledger = binding.ledger || { overview: [], pages: [], units: {} };
    const save = () => {
      active();
      bindings.set(key, { ...bindings.get(key), ledger });
    };
    const main = { ...binding, anchors: ledger.anchors };
    const read = part => api.readDoc(part.documentId);
    const root = (doc, part) => order(doc, part.documentId);
    function ranges(doc, part) {
      const blocks = root(doc, part);
      const indexes = part.anchors.map(id => blocks.findIndex(block => block.id === id));
      requireDoc(indexes.every((index, i) => index >= 0 && (!i || index > indexes[i - 1])), '飞书分区锚点已移动或删除，请核对原文档');
      return { blocks, indexes };
    }
    const overviewBlocks = doc => {
      const { blocks, indexes } = ranges(doc, main);
      return blocks.slice(indexes[0] + 1, indexes[1]);
    };

    function applied(step, doc, returned = []) {
      const blocks = order(doc, step.documentId);
      if (step.kind === 'patch') {
        const byId = new Map(blocks.map(block => [block.id, block]));
        const found = step.patch.map(({ id }) => byId.get(id));
        return doc.revision !== step.revision && found.every((block, i) => block?.text === step.patch[i].text) ? found : null;
      }
      if (step.kind === 'delete') return step.ids.every(id => !doc.blocks.some(block => block.id === id)) ? [] : null;
      if (returned.length) {
        if (returned.length !== step.lines.length) return null;
        const ids = new Set(returned);
        const found = blocks.filter(block => ids.has(block.id));
        return found.every(block => block.type === 2) && equal(found.map(block => block.text), step.lines) ? found : null;
      }
      if (doc.revision === step.revision) return null;
      const before = step.before ? blocks.findIndex(block => block.id === step.before) : -1;
      const after = step.after ? blocks.findIndex(block => block.id === step.after) : blocks.length;
      if (step.before && before < 0 || after <= before) return null;
      const old = new Set(step.previousIds);
      const added = blocks.slice(before + 1, after).filter(block => !old.has(block.id));
      const matches = added.flatMap((_, i) => {
        const batch = added.slice(i, i + step.lines.length);
        return batch.every(block => block.type === 2) && equal(batch.map(block => block.text), step.lines) ? [batch] : [];
      });
      requireDoc(matches.length <= 1, '飞书新增区块有多个匹配结果，请核对纪要锚点');
      return matches[0] || null;
    }

    function commit(step, doc, blocks) {
      const { effect } = step;
      if (effect === 'layout') {
        const part = step.documentId === main.documentId ? main : ledger.pages.find(page => page.documentId === step.documentId);
        part.anchors = blocks.slice(0, part === main ? sections.length : memoSections.length).map(block => block.id);
        if (part === main) ledger.anchors = part.anchors;
      } else if (effect === 'overview') {
        const changed = new Map(blocks.map(block => [block.id, proof(block)]));
        ledger.overview = ledger.overview.map(block => changed.get(block.id) || block)
          .filter(block => !step.ids?.includes(block.id));
        if (step.kind === 'append') ledger.overview.push(...blocks.map(proof));
        ledger.overviewRevision = step.resultRevision || doc.revision;
        if (ledger.overwrite?.operation === step.operation) ledger.overwrite.revision = ledger.overviewRevision;
      } else {
        const entry = ledger.memo;
        entry.blocks.push(...blocks.map(block => block.id));
        entry.anchor ||= blocks[0]?.id;
        entry.batches.push({ documentId: step.documentId, token: step.token, revision: step.revision,
          verifiedRevision: doc.revision, blockIds: blocks.map(block => block.id) });
        entry.offset += blocks.length;
      }
      delete ledger.pending;
      save();
    }

    async function send(step, doc, fresh = false) {
      let matched = fresh ? null : applied(step, doc, step.returned);
      if (!matched) {
        if (step.operation !== op.id && doc.revision === step.revision) {
          delete ledger.pending;
          save();
          return doc;
        }
        active();
        try {
          if (step.effect === 'overview' && api.readRevision && await api.readRevision(step.documentId) !== step.revision) {
            throw Object.assign(new RequestError(409, '飞书概览版本刚有变化，请重新核对'), { definitelyNotSent: true });
          }
          active();
          let response;
          if (step.kind === 'append') response = await api.append(step.documentId, step.revision, step.token, step.lines, step.index);
          else if (step.kind === 'patch') response = await api.patch(step.documentId, step.revision, step.token, step.patch);
          else response = await api.remove(step.documentId, step.revision, step.token, step.index, step.index + step.ids.length);
          step.returned = response?.children?.map(block => block.block_id);
          step.resultRevision = response?.document_revision_id;
          save();
        } catch (failure) {
          if (failure.status !== 409) throw failure;
          const latest = await api.readDoc(step.documentId);
          matched = applied(step, latest, step.returned);
          if (!matched) {
            delete ledger.pending;
            save();
            throw failure;
          }
          commit(step, latest, matched);
          return latest;
        }
        doc = await api.readDoc(step.documentId);
        matched = applied(step, doc, step.returned);
      }
      requireDoc(matched, '飞书区块写入结果待核对');
      commit(step, doc, matched);
      return doc;
    }

    async function mutate(part, doc, step) {
      ledger.pending = { ...step, documentId: part.documentId, operation: op.id, revision: doc.revision, token: randomUUID() };
      save();
      return send(ledger.pending, doc, true);
    }

    function append(part, doc, index, lines, effect) {
      const blocks = root(doc, part);
      return mutate(part, doc, { kind: 'append', effect, index, lines, before: blocks[index - 1]?.id,
        after: blocks[index]?.id, previousIds: blocks.map(block => block.id) });
    }

    if (ledger.pending) {
      const pending = ledger.pending;
      await send(pending, await api.readDoc(pending.documentId));
    }
    let doc = await read(main);
    if (!main.anchors) {
      const headings = binding.blocks?.length ? [...sections, '旧版档案（历史归档）'] : sections;
      doc = await append(main, doc, 0, headings, 'layout');
    }

    const diff = remote => {
      const current = overviewBlocks(remote).map(proof);
      const byId = new Map(ledger.overview.map(block => [block.id, block]));
      return { revision: remote.revision, version: op.version, feishu: current.map(({ id, text, type, style }) => ({
        blockId: id, text, type, changed: byId.get(id)?.style !== style || byId.get(id)?.text !== text,
      })), ai: overview, removed: ledger.overview.filter(block => !current.some(item => item.id === block.id)).map(proof) };
    };
    if (decision) {
      const current = diff(doc);
      if (decision.revision !== doc.revision || op.conflict?.revision !== decision.revision || op.conflict.version !== op.version) {
        reportConflict(current);
        throw new RequestError(409, '飞书文档版本已变化，请查看最新差异后再决定');
      }
      active();
      if (decision.action === 'keep-feishu') {
        ledger.frozen = { at: date(), actor: decision.actor, revision: doc.revision };
        delete ledger.overwrite;
      } else {
        const top = overviewBlocks(doc);
        const byParent = Map.groupBy(doc.blocks, block => block.parent);
        const subtree = block => [block, ...(byParent.get(block.id) || []).flatMap(subtree)];
        const backupKey = main.documentId + '|' + doc.revision;
        if (!backups.get(backupKey)) backups.set(backupKey, { documentId: main.documentId, revision: doc.revision,
          operationId: op.id, actor: decision.actor, at: date(), blocks: top.flatMap(subtree) });
        ledger.overwrite = { operation: op.id, revision: doc.revision };
      }
      ledger.overview = overviewBlocks(doc).map(proof);
      ledger.overviewRevision = doc.revision;
      save();
    }

    const diverged = remote => !equal(overviewBlocks(remote).map(proof), ledger.overview) ||
      ledger.overwrite && (ledger.overwrite.operation !== op.id || ledger.overwrite.revision !== remote.revision);
    async function updateOverview() {
      if (ledger.frozen || diverged(doc)) return;
      for (;;) {
        const owned = overviewBlocks(doc);
        if (diverged(doc)) break;
        const invalid = owned.findIndex(block => block.type !== 2 || block.raw?.children?.length);
        if (invalid >= 0 || owned.length > overview.length) {
          const offset = invalid >= 0 ? invalid : overview.length;
          const ids = owned.slice(offset, offset + (invalid >= 0 ? 1 : batchSize)).map(block => block.id);
          doc = await mutate(main, doc, { kind: 'delete', effect: 'overview', ids,
            index: ranges(doc, main).indexes[0] + 1 + offset });
        } else if (owned.length < overview.length) {
          doc = await append(main, doc, ranges(doc, main).indexes[1], overview.slice(owned.length, owned.length + batchSize), 'overview');
        } else {
          const patch = owned.flatMap((block, i) => block.text === overview[i] && !ledger.overwrite ? [] :
            [{ id: block.id, text: overview[i] }]);
          if (!patch.length) break;
          // Reformat human-edited text even if its plain text matches the desired value.
          for (let i = 0; i < patch.length; i += batchSize) {
            if (diverged(doc)) break;
            doc = await mutate(main, doc, { kind: 'patch', effect: 'overview', patch: patch.slice(i, i + batchSize) });
          }
          break;
        }
      }
    }
    try { await updateOverview(); }
    catch (error) {
      if (error.status !== 409) throw error;
      doc = await read(main);
      if (decision) {
        reportConflict(diff(doc));
        throw error;
      }
      if (!diverged(doc)) throw error;
    }
    const hasConflict = !ledger.frozen && diverged(doc);
    if (!hasConflict) delete ledger.overwrite;
    save();

    async function continuation() {
      let part = ledger.pages.at(-1);
      if (part && !part.anchors) return part;
      const number = ledger.pages.length + 1;
      const title = op.customerId + '｜跟进纪要续篇 ' + number;
      // A node creation has no client token. Recover only a unique node under this customer's own document.
      const candidates = (await api.children(target.space, main.nodeToken)).filter(node => node.title === title);
      requireDoc(candidates.length <= 1, '跟进纪要续篇有多个同名节点，请核对');
      requireDoc(!ledger.creatingPage || candidates.length === 1, '跟进纪要续篇创建结果待核对');
      requireDoc(!candidates.length || ledger.creatingPage?.title === title, '发现同名跟进纪要续篇，请核对后重新命名');
      if (!candidates.length) {
        ledger.creatingPage = { title, at: date() };
        save();
      }
      let node;
      try { node = candidates[0] || await api.create(target.space, main.nodeToken, title); }
      catch (failure) {
        if (failure.definitelyNotSent) {
          delete ledger.creatingPage;
          save();
        }
        throw failure;
      }
      requireDoc(node?.node_token && node.obj_token && node.obj_type === 'docx' &&
        node.parent_node_token === main.nodeToken && String(node.space_id) === target.space, '跟进纪要续篇目录待核对');
      part = { documentId: node.obj_token, nodeToken: node.node_token, url: target.origin + '/wiki/' + node.node_token };
      ledger.pages.push(part);
      delete ledger.creatingPage;
      save();
      return part;
    }

    const memoDocuments = new Map([[main.documentId, doc]]);
    if (ledger.memo) {
      if (units(ledger.units).some(unit => unit.id === ledger.memo.id && unit.version === ledger.memo.version)) await finishMemo();
      else saveMemo(false);
    }
    for (const unit of units(ledger.units)) {
      const previous = Object.hasOwn(ledger.units, unit.id) ? ledger.units[unit.id] : null;
      if (previous?.version === unit.version) continue;
      const revision = (previous?.revision || 0) + 1;
      const header = unit.label + (revision > 1 ? ' · 第 ' + revision + ' 版' : '');
      ledger.memo = { id: unit.id, version: unit.version, revision, label: unit.label,
        lines: [header, ...unit.lines], offset: 0, blocks: [], batches: [] };
      save();
      await finishMemo();
    }

    async function finishMemo() {
      const memo = ledger.memo;
      while (memo.offset < memo.lines.length) {
        let part = ledger.pages.at(-1) || main;
        let remote = memoDocuments.get(part.documentId) || await read(part);
        if (remote.blocks.length >= safeCapacity) {
          part = await continuation();
          remote = await read(part);
        }
        if (part !== main && !part.anchors) {
          await beforePageWrite?.(part, binding);
          remote = await append(part, remote, 0, memoSections, 'layout');
        }
        const { indexes } = ranges(remote, part);
        const lines = memo.lines.slice(memo.offset, memo.offset + Math.min(batchSize, safeCapacity - remote.blocks.length));
        requireDoc(lines.length, '飞书跟进纪要续篇容量待核对');
        memoDocuments.set(part.documentId, await append(part, remote, indexes.at(-1), lines, 'memo'));
      }
      saveMemo(true);
    }
    function saveMemo(complete) {
      const memo = ledger.memo;
      const { lines, offset, ...entry } = memo;
      storage.transaction(() => {
        if (offset) {
          receipts.set(main.documentId + '|' + contextHash([memo.id, memo.revision]), { ...entry, complete, verifiedAt: date() });
          ledger.units[memo.id] = { version: complete ? memo.version : null, revision: memo.revision, label: memo.label, anchor: memo.anchor };
        }
        delete ledger.memo;
        save();
      });
    }

    doc = await read(main);
    const conflict = !ledger.frozen && (hasConflict || diverged(doc)) ? diff(doc) : null;
    return { revision: doc.revision, conflict, frozen: Boolean(ledger.frozen), pages: ledger.pages.map(page => page.url) };
  };
}

export function createRichMinutesLedger({ storage, now = Date.now, dateFor = dateInTimezone, generateGraphics = renderFollowupGraphics }) {
  const bindings = storage.doc('customer-followup-bindings');
  const receipts = storage.doc('customer-followup-memo-receipts');
  const backups = storage.doc('customer-followup-overview-backups');
  const date = () => new Date(now()).toISOString();

  return async function publishRich({ key, binding, api, target, op, content, units, rowUrl, workbenchUrl, active, decision, reportConflict }) {
    const ledger = binding.ledger?.rich ? binding.ledger : {
      rich: true, anchors: null, overview: [], overviewHash: null, todoLinksHash: null, pages: [], units: {},
    };
    const save = () => {
      active();
      bindings.set(key, { ...bindings.get(key), ledger });
    };
    const read = () => api.readDoc(binding.documentId);
    const rootBlocks = doc => order(doc, binding.documentId);
    const sectionIndexes = doc => {
      const blocks = rootBlocks(doc);
      const indexes = (ledger.anchors || []).map(id => blocks.findIndex(block => block.id === id));
      requireDoc(indexes.length === richSectionHeadings.length && indexes.every((idx, i) => idx >= 0 && (!i || idx > indexes[i - 1])),
        '飞书智能纪要分区锚点已移动或删除，请核对原文档');
      return { blocks, indexes };
    };
    const rangeProofs = (doc, startAnchor, endAnchor) => {
      const { blocks, indexes } = sectionIndexes(doc);
      return blocks.slice(indexes[startAnchor] + 1, indexes[endAnchor]).map(proof);
    };

    let doc = await read();

    // Existing documents keep their original heading IDs and text.
    if (!ledger.anchors) {
      const headings = richSectionHeadings;
      const nodes = headings.map((text, idx) => ({
        block_id: 'sec_' + idx, block_type: 3, heading1: { elements: [{ text_run: { content: text, text_element_style: {} } }], style: {} },
      }));
      const matchingHeadings = remote => {
        const first = rootBlocks(remote).slice(0, headings.length);
        return first.length === headings.length && first.every((block, i) => block.type === 3 && block.text === headings[i])
          ? first.map(block => block.id) : null;
      };
      if (!ledger.layoutRequest) {
        ledger.layoutRequest = { revision: doc.revision, token: randomUUID() };
        save();
      }
      if (doc.revision === ledger.layoutRequest.revision) {
        active();
        await api.appendRich(binding.documentId, doc.revision, ledger.layoutRequest.token, {
          childrenId: nodes.map(node => node.block_id), descendants: nodes, index: 0,
        });
        doc = await read();
      }
      ledger.anchors = matchingHeadings(doc);
      requireDoc(ledger.anchors, '飞书智能纪要分区初始化结果待核对');
      delete ledger.layoutRequest;
      save();
    }

    const buildDiff = remote => {
      const current = rangeProofs(remote, 0, 1);
      const byId = new Map((ledger.overview || []).map(block => [block.id, block]));
      return {
        revision: remote.revision, version: op.version,
        feishu: current.map(({ id, text, type, style }) => ({
          blockId: id, text, type, changed: byId.get(id)?.style !== style || byId.get(id)?.text !== text,
        })),
        ai: buildRichOverviewBlocks(content).descendants.filter(node => node.text)
          .map(node => node.text.elements.map(el => el.text_run.content).join('')),
        removed: (ledger.overview || []).filter(block => !current.some(item => item.id === block.id)).map(proof),
      };
    };

    if (decision) {
      const current = buildDiff(doc);
      if (decision.revision !== doc.revision || op.conflict?.revision !== decision.revision || op.conflict.version !== op.version) {
        reportConflict(current);
        throw new RequestError(409, '飞书文档版本已变化，请查看最新差异后再决定');
      }
      active();
      if (decision.action === 'keep-feishu') {
        ledger.frozen = { at: date(), actor: decision.actor, revision: doc.revision };
        delete ledger.overwrite;
      } else {
        const { blocks, indexes } = sectionIndexes(doc);
        const top = blocks.slice(indexes[0] + 1, indexes[1]);
        const byParent = Map.groupBy(doc.blocks, block => block.parent);
        const subtree = block => [block, ...(byParent.get(block.id) || []).flatMap(subtree)];
        const backupKey = binding.documentId + '|' + doc.revision;
        if (!backups.get(backupKey)) backups.set(backupKey, { documentId: binding.documentId, revision: doc.revision,
          operationId: op.id, actor: decision.actor, at: date(), blocks: top.flatMap(subtree) });
        ledger.overwrite = { operation: op.id, revision: doc.revision };
      }
      ledger.overview = rangeProofs(doc, 0, 1);
      save();
    }

    const diverged = remote => !equal(rangeProofs(remote, 0, 1), ledger.overview || []) ||
      Boolean(ledger.overwrite && (ledger.overwrite.operation !== op.id || ledger.overwrite.revision !== remote.revision));

    async function clearRange(startAnchor, endAnchor) {
      const { indexes } = sectionIndexes(doc);
      const start = indexes[startAnchor] + 1;
      const end = indexes[endAnchor];
      if (end > start) {
        active();
        await api.remove(binding.documentId, doc.revision, randomUUID(), start, end);
        doc = await read();
      }
    }

    async function insertRichAt(anchorIndex, payload) {
      if (!payload.childrenId?.length) return [];
      const { indexes } = sectionIndexes(doc);
      active();
      const res = await api.appendRich(binding.documentId, doc.revision, randomUUID(), {
        childrenId: payload.childrenId, descendants: payload.descendants, index: indexes[anchorIndex],
      });
      const relations = new Map((res?.block_id_relations || []).map(rel => [rel.temporary_block_id, rel.block_id]));
      doc = await read();
      return relations;
    }

    async function publishImages(graphics) {
      for (const [slot, image] of Object.entries(ledger.images || {})) {
        if (image.status === 'success') continue;
        const block = doc.blocks.find(row => row.id === image.blockId && row.type === 27);
        const png = graphics[slot + 'Png'];
        const remote = block?.raw?.image?.token;
        if (remote && remote === image.fileToken) {
          image.status = 'success';
          save();
          continue;
        }
        if (!block || remote || !api.replaceImage || (!image.fileToken && (!png?.buffer || !api.uploadImage))) {
          image.status = 'failed';
          save();
          continue;
        }
        if (!image.fileToken) {
          active();
          try {
            image.fileToken = await api.uploadImage(image.blockId, png.fileName, png.buffer);
          } catch (error) {
            image.status = 'failed';
            save();
            if (error.status === 403 || error.forbidden) throw error;
            continue;
          }
          image.width = png.width;
          image.height = png.height;
          save(); // PATCH 失败后复用素材，不再上传。
        }
        if (!image.fileToken) {
          image.status = 'failed';
          save();
          continue;
        }
        active();
        try {
          await api.replaceImage(binding.documentId, image.blockId, doc.revision, image.requestToken,
            { fileToken: image.fileToken, width: image.width, height: image.height });
        } catch (error) {
          image.status = 'failed';
          save();
          if ([403, 409].includes(error.status) || error.forbidden) throw error;
        }
        // 超时也回读实际绑定，不能覆盖已有人工图片。
        doc = await read();
        const actual = doc.blocks.find(row => row.id === image.blockId)?.raw?.image?.token;
        image.status = actual === image.fileToken ? 'success' : 'failed';
        if (image.status === 'success') ledger.overview = rangeProofs(doc, 0, 1);
        save();
      }
    }

    const imageInput = contextHash([op.version, content, target.enableGraphics !== false]);
    const resume = !decision && ledger.imageInput === imageInput && ledger.overviewHash && !ledger.overwrite;
    if (op.document && !decision && !resume) throw new RequestError(409, '档案版本或配图已变化，请重新核对');
    const slots = resume ? Object.keys(ledger.images || {}).filter(slot =>
      ledger.images[slot].status !== 'success' && !ledger.images[slot].fileToken) : ['summary', 'journey'];
    const graphics = !ledger.frozen && target.enableGraphics !== false && slots.length
      ? await generateGraphics(content, { slots }) : {};
    const overviewPayload = !resume && buildRichOverviewBlocks(content, {
      includeSummaryImage: Boolean(graphics.summaryPng?.buffer),
      includeJourneyImage: Boolean(graphics.journeyPng?.buffer),
    });
    const nextOverviewHash = resume ? ledger.overviewHash :
      contextHash([overviewPayload, graphics.specs?.summaryHash || '', graphics.specs?.journeyHash || '']);

    let hasConflict = false;
    if (!ledger.frozen) {
      if (diverged(doc)) {
        hasConflict = true;
      } else if (ledger.overviewHash !== nextOverviewHash || ledger.overwrite) {
        try {
          await clearRange(0, 1);
          ledger.overview = rangeProofs(doc, 0, 1);
          ledger.overviewHash = null;
          save();
          const relations = await insertRichAt(1, overviewPayload);
          ledger.imageInput = imageInput;
          ledger.images = Object.fromEntries(overviewPayload.images.map(({ slot, tempId }) =>
            [slot, { version: op.version, blockId: relations.get(tempId) || null, status: 'pending',
              fileToken: null, requestToken: randomUUID() }]));
          ledger.overview = rangeProofs(doc, 0, 1);
          ledger.overviewHash = nextOverviewHash;
          delete ledger.overwrite;
          save();
        } catch (err) {
          if (err.status !== 409) throw err;
          doc = await read();
          if (decision) {
            reportConflict(buildDiff(doc));
            throw err;
          }
          if (!diverged(doc)) throw err;
          hasConflict = true;
        }
      }
    }

    if (!hasConflict && !ledger.frozen && ledger.images && ledger.overviewHash === nextOverviewHash) {
      if (ledger.imageInput !== imageInput) {
        ledger.imageInput = imageInput;
        for (const image of Object.values(ledger.images)) image.version = op.version;
        save();
      }
      await publishImages(graphics);
      if (resume && op.document?.version === op.version) {
        return { revision: doc.revision, pages: [], rich: true, images: ledger.images };
      }
    }

    // A date heading and its first unit share one Feishu request and one local receipt.
    const days = ledger.days ||= {};
    async function finishRichMemo(step) {
      const { payload, day, newDay, unitId, version, revision, label, at } = step;
      const range = () => {
        const { blocks, indexes } = sectionIndexes(doc);
        const before = blocks.findIndex(block => block.id === step.before);
        const after = blocks.findIndex(block => block.id === step.after);
        requireDoc(before >= indexes[1] && before < after && after <= indexes[2], '飞书纪要写入位置已变化，请核对');
        return { index: after, added: blocks.slice(before + 1, after) };
      };
      let { index, added } = range();
      if (!added.length) {
        active();
        await api.appendRich(binding.documentId, doc.revision, step.token, { ...payload, index });
        doc = await read();
        ({ added } = range());
      }
      const nodes = new Map(payload.descendants.map(node => [node.block_id, node]));
      requireDoc(added.length === payload.childrenId.length && added.every((block, i) => {
        const node = nodes.get(payload.childrenId[i]);
        const content = Object.values(node).find(value => Array.isArray(value?.elements));
        const text = content?.elements.map(el => el.text_run.content).join('') || '';
        return block.type === node.block_type && block.text === text;
      }), '飞书纪要写入结果待核对');
      const ids = added.map(block => block.id);
      storage.transaction(() => {
        if (newDay) days[day] = ids.shift();
        const entry = { version, revision, label, day, at, anchor: ids[0] };
        ledger.units[unitId] = entry;
        receipts.set(binding.documentId + '|' + contextHash([unitId, revision]), {
          ...entry, id: unitId, blocks: ids, complete: true, verifiedAt: date(),
        });
        delete ledger.pendingRichMemo;
        save();
      });
    }
    if (ledger.pendingRichMemo) await finishRichMemo(ledger.pendingRichMemo);
    for (const unit of units(ledger.units)) {
      const previous = ledger.units[unit.id];
      if (previous?.version === unit.version) continue;
      const revision = (previous?.revision || 0) + 1;
      const day = (unit.at && dateFor(unit.at)) || previous?.day || dateFor(op.createdAt || now());
      const { blocks, indexes } = sectionIndexes(doc);
      const later = Object.keys(days).filter(key => key > day).sort()[0];
      let end = later ? blocks.findIndex(block => block.id === days[later]) : indexes[2];
      const start = days[day] ? blocks.findIndex(block => block.id === days[day]) : indexes[1];
      requireDoc(start >= indexes[1] && end <= indexes[2] && end > start, '飞书纪要日期分组已移动或删除');
      const at = unit.at || previous?.at || null;
      if (at && days[day]) {
        const laterAnchors = new Set(Object.values(ledger.units).filter(entry => entry.day === day &&
          Date.parse(entry.at) > Date.parse(at)).map(entry => entry.anchor));
        const next = blocks.findIndex((block, i) => i > start && i < end && laterAnchors.has(block.id));
        if (next >= 0) end = next;
      }
      const newDay = !days[day];
      const payload = buildRichMemoUnitBlocks({ ...unit,
        richTitle: (unit.richTitle || unit.label) + (revision > 1 ? ' · 第 ' + revision + ' 版' : ''),
      }, newDay && day);
      ledger.pendingRichMemo = { unitId: unit.id, version: unit.version, revision, label: unit.label, at, day, newDay,
        payload: { childrenId: payload.childrenId, descendants: payload.descendants },
        before: blocks[end - 1].id, after: blocks[end].id, token: randomUUID() };
      save();
      await finishRichMemo(ledger.pendingRichMemo);
    }

    // 4. Refresh 「待办」 and 「相关链接」 sections (leaving 「人工备注」 untouched)
    const todoAndLinks = buildRichTodoAndLinksBlocks(content, { rowUrl, workbenchUrl });
    if (ledger.todoLinksHash !== todoAndLinks.hash) {
      await clearRange(2, 3);
      await insertRichAt(3, todoAndLinks.todoPayload);
      await clearRange(3, 4);
      await insertRichAt(4, todoAndLinks.linkPayload);
      ledger.todoLinksHash = todoAndLinks.hash;
      save();
    }

    doc = await read();
    const conflict = !ledger.frozen && (hasConflict || diverged(doc)) ? buildDiff(doc) : null;
    return { revision: doc.revision, conflict, frozen: Boolean(ledger.frozen), pages: [], rich: true,
      ...(!ledger.frozen && { images: ledger.images }),
      ...(graphics.degraded && { graphics: { status: 'degraded', reason: graphics.reason } }) };
  };
}

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { matchConversation } from '../sales-inbox/conversation-matcher.mjs';
import { isLocalWeComCustomerId, isWeComCustomerId } from '../sales-inbox/wecom-leads.mjs';
import { humanOutgoing } from '../sales-inbox/collector/archive-messages.mjs';
import { openLocalWeComDatabase } from '../sales-inbox/local-wecom-chats.mjs';

function fingerprint(root) {
  const hash = createHash('sha256');
  function visit(relative) {
    const file = join(root, relative);
    const stat = lstatSync(file);
    if (stat.isSymbolicLink()) throw new Error('数据副本不能包含符号链接');
    hash.update(JSON.stringify([relative, stat.isDirectory()]));
    if (stat.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(join(relative, name));
    } else hash.update(createHash('sha256').update(readFileSync(file)).digest());
  }
  visit('');
  return hash.digest('hex');
}

async function oldMatcher(revision) {
  const code = spawnSync('git', ['show', revision + ':sales-inbox/conversation-matcher.mjs'], {
    cwd: fileURLToPath(new URL('../', import.meta.url)), windowsHide: true,
  });
  if (code.status !== 0) throw new Error('找不到固定版本的原匹配器');
  return (await import('data:text/javascript;base64,' + code.stdout.toString('base64'))).matchConversation;
}

function evaluate(conversations, candidates, matcher, signalCounters = false) {
  const totals = { bind: 0, suggest: 0, none: 0 };
  const unique = {};
  const hits = {};
  const pairs = {};
  const reasons = { noOutgoing: 0, outgoingOutsideWindow: 0 };
  const methods = {};
  const bound = new Set();
  for (const { owner, clues } of conversations) {
    const options = { ownerId: owner, boundLeadIds: bound, includeSignals: signalCounters };
    const result = matcher(clues, candidates, options);
    totals[result.decision]++;
    if (result.decision === 'bind') {
      bound.add(result.leadId);
      methods[result.method] = (methods[result.method] || 0) + 1;
    }
    if (result.decision === 'none') reasons[clues.firstOutgoingAt ? 'outgoingOutsideWindow' : 'noOutgoing']++;
    for (const [signal, count] of Object.entries(result.signals || {})) {
      hits[signal] = (hits[signal] || 0) + Number(count > 0);
      unique[signal] = (unique[signal] || 0) + Number(count === 1);
      pairs[signal] = (pairs[signal] || 0) + count;
    }
  }
  return { ...totals, methods, ...(signalCounters ? { signals: hits, unique, pairs, noneReasons: reasons } : {}) };
}

async function rehearse(source, link) {
  const original = fingerprint(source);
  const tempRoot = resolve(tmpdir());
  const folder = mkdtempSync(join(tempRoot, 'dsh-r3-rehearsal-'));
  try {
    cpSync(source, folder, { recursive: true, force: false });
    const migration = spawnSync(process.execPath, [fileURLToPath(new URL('./migrate-people.mjs', import.meta.url)),
      '--data-dir', folder, '--apply', '--link', link], { windowsHide: true });
    if (migration.status !== 0) throw new Error('R1 人员迁移未完成');
    const db = openLocalWeComDatabase(join(folder, 'workbench.sqlite'));
    let candidates;
    let conversations;
    let messages;
    try {
      const data = db.prepare('SELECT body FROM customers ORDER BY id').all().map(row => JSON.parse(row.body));
      candidates = data.filter(lead => isWeComCustomerId(lead.id) && lead.wecom?.externalId && !lead.wecom.local);
      // This snapshot can only simulate the already available API customers as imported.
      const update = db.prepare('UPDATE customers SET body = ? WHERE id = ?');
      db.exec('BEGIN IMMEDIATE');
      for (const lead of candidates) {
        lead.wecom.backfill = true;
        update.run(JSON.stringify(lead), lead.id);
      }
      db.exec('COMMIT');
      writeFileSync(join(folder, 'wecom-sync.state.json'), JSON.stringify({ baselineDone: true,
        backfillDone: new Date().toISOString(),
        seen: Object.fromEntries(candidates.map(lead => [lead.wecom.externalId, { leadId: lead.id }])) }));
      const read = db.prepare(`SELECT sent_at at, direction, kind, raw_type FROM local_chat_messages
        WHERE lead = ? AND owner = ? ORDER BY julianday(sent_at), id`);
      const readName = db.prepare('SELECT last_name FROM employee_chat_threads WHERE lead = ? ORDER BY rowid LIMIT 1');
      messages = 0;
      conversations = data.filter(lead => isLocalWeComCustomerId(lead.id)).map(lead => {
        const rows = read.all(lead.id, lead.owner.id);
        messages += rows.length;
        return { owner: lead.owner.id, clues: { name: lead.name, displayName: readName.get(lead.id)?.last_name,
          metadata: lead.metadata ?? lead.wecom?.metadata, firstAt: rows[0]?.at, firstOutgoingAt: rows.find(humanOutgoing)?.at,
          addedAt: lead.addedAt ?? lead.wecom?.addedAt } };
      });
    } finally { db.close(); }
    assert.equal(conversations.length, 138);
    assert.equal(conversations.every(row => /^P-/.test(row.owner)), true);
    const taskA = evaluate(conversations, candidates, await oldMatcher('ea1707d'));
    const beforeR3 = evaluate(conversations, candidates, await oldMatcher('4f236bb'));
    const r3 = evaluate(conversations, candidates, matchConversation, true);
    const delta = Object.fromEntries(['bind', 'suggest', 'none'].map(key => [key, r3[key] - taskA[key]]));
    const sourceChanges = Number(fingerprint(source) !== original);
    assert.equal(sourceChanges, 0);
    return { apiCustomers: candidates.length, ownerScopedCustomers: candidates.filter(lead => lead.owner?.id === conversations[0].owner).length,
      localConversations: conversations.length, messages, outgoingClues: conversations.filter(row => row.clues.firstOutgoingAt).length,
      additionClues: conversations.filter(row => row.clues.addedAt).length, taskA, beforeR3, r3, delta, sourceChanges };
  } finally {
    if (dirname(folder) === tempRoot && basename(folder).startsWith('dsh-r3-rehearsal-')) rmSync(folder, { recursive: true, force: true });
  }
}

const { values } = parseArgs({ options: { source: { type: 'string' }, link: { type: 'string' } } });
if (!values.source || !values.link) throw new Error('用法：node scripts/rehearse-collector-matching.mjs --source <只读数据副本> --link <R1 映射>');
console.log(JSON.stringify(await rehearse(resolve(values.source), values.link), null, 2));

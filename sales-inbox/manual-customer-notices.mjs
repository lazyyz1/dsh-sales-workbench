import { isManualCustomer } from './customer-keys.mjs';

const plain = content => ({ tag: 'plain_text', content });
const markdown = content => ({ tag: 'markdown', content });
const cleanText = s => String(s ?? '').replace(/[<>\r\n]/g, ' ').trim().slice(0, 160);
const mdPlain = s => cleanText(s).replace(/([*~\[\]()\\`_])/g, '\\$1');
const column = (elements, extra = {}) => ({ tag: 'column', width: 'weighted', weight: 1, vertical_spacing: '6px', ...extra, elements });
const columns = (groups, extra = {}) => ({ tag: 'column_set', flex_mode: 'none', horizontal_spacing: '12px', ...extra, columns: groups.map(g => Array.isArray(g) ? column(g) : g) });
const button = (title, url, type) => ({ tag: 'button', text: plain(title), type, width: 'fill',
  behaviors: [{ type: 'open_url', default_url: url }] });

export function buildManualNoticeCard(payload, workbenchOrigin, rowUrl) {
  const { id, name, ownerName, enteredAt, organization, contact, sourceNote } = payload;
  const entered = new Date(enteredAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  const buttons = [];
  if (workbenchOrigin) buttons.push([button('打开销售工作台',
    workbenchOrigin + '/sales/m/c/' + encodeURIComponent(id), 'primary_filled')]);
  if (rowUrl) buttons.push([button('查看客户总表', rowUrl, 'default')]);
  // Feishu Card JSON 2.0 uses markdown (div is legacy 1.0); strip angle brackets & escape markdown so user text cannot inject mentions or links.
  const info = (label, value, bold = false) => value
    ? [markdown(`<font color='grey'>${label}</font>\n${bold ? '**' + mdPlain(value) + '**' : mdPlain(value)}`)]
    : [];
  return {
    schema: '2.0', config: { update_multi: true, width_mode: 'default',
      summary: { content: `客资进入 · 手动添加｜${cleanText(ownerName)} · ${cleanText(name)}` } },
    header: { title: plain('客资进入 · 手动添加'), subtitle: plain('销售工作台手动录入 · 请及时跟进'), template: 'blue',
      text_tag_list: [{ tag: 'text_tag', text: plain('手动添加'), color: 'blue' }] },
    body: { direction: 'vertical', padding: '12px 12px 16px 12px', elements: [
      columns([column([
        markdown("<font color='grey'>负责销售</font>"),
        markdown(`**<font color='blue'>${mdPlain(ownerName)}</font>**`),
      ], { padding: '10px 12px', vertical_spacing: '4px' })], { background_style: 'blue-50', margin: '0px 0px 10px 0px' }),
      columns([
        [...info('客户称呼', name, true), ...info('录入方式', '手动添加'), ...info('机构名称', organization)],
        [...info('录入时间（北京时间）', entered), ...info('联系方式', contact), ...info('来源备注', sourceNote)],
      ], { margin: '0px 0px 10px 0px' }),
      markdown("<at id=all></at> <font color='grey'>请负责销售及时跟进</font>"),
      ...(buttons.length ? [columns(buttons, { horizontal_spacing: '8px', margin: '8px 0px 0px 0px' })] : []),
    ] },
  };
}

export function createManualCustomerNotices({ storage, businessLines, feishuTargets, readSyncConfig,
  workbenchOrigin, workspaceTenant, aiTable, sendFeishuGroupText, disabled = () => false, now = Date.now, logger = console }) {
  const ledger = storage.doc('manual-customer-notices');
  const target = owner => businessLines.chatFor(owner) ||
    feishuTargets.group('newFriend', readSyncConfig().newFriendFeishu?.chatId) || '';
  const warn = message => logger.warn?.('[sales-inbox] 手动客资' + message);
  function enqueue(lead) {
    const { id, name, owner, enteredAt, tenantKey, manualEntry: { organization, contact, sourceNote } } = lead;
    const chatId = target(owner.id);
    const queued = Boolean(chatId && !disabled());
    ledger.set(id, { status: queued ? 'pending' : 'skipped', chatId, idempotencyKey: 'notice-' + id,
      attempts: 0, nextAttemptAt: queued ? now() : null, messageId: null, lastError: null,
      payload: { id, name, ownerName: owner.name, ownerId: owner.id, tenantKey, enteredAt, organization, contact, sourceNote } });
    if (!disabled()) storage.afterCommit(() => {
      void deliver(id, () => false, true).catch(() => warn('同步待重试'));
    });
    return { queued, chatConfigured: Boolean(chatId) };
  }

  function current(id, row) {
    const lead = storage.getCustomer(id)?.body;
    if (!isManualCustomer(lead) || lead.tenantKey !== row.payload.tenantKey) {
      ledger.delete(id);
      return false;
    }
    if (workspaceTenant && workspaceTenant() !== lead.tenantKey) {
      ledger.set(id, { ...row, status: 'skipped', nextAttemptAt: null, lastError: '工作台租户已变更' });
      return false;
    }
    return lead;
  }

  async function deliver(id, stopped, initial = false) {
    if (stopped() || disabled()) return;
    const row = storage.transaction(() => {
      const item = ledger.get(id);
      if (!item || !current(id, item)) return;
      if (item.status !== 'pending') return initial && item.status === 'skipped' ? item : undefined;
      if (item.nextAttemptAt > now()) return;
      // A crashed worker releases its claim by timeout. Retries reuse the same Feishu UUID.
      return ledger.update(id, () => ({ ...item, attempts: item.attempts + 1, nextAttemptAt: now() + 120_000 }));
    });
    if (!row) return;
    const cancelled = () => stopped() || disabled() || (workspaceTenant && workspaceTenant() !== row.payload.tenantKey);
    let rowUrl;
    try {
      if (!aiTable.recordUrl(id)) await aiTable.basics(cancelled, id);
      rowUrl = aiTable.recordUrl(id);
    } catch { warn('总表建行暂未成功'); }
    if (row.status !== 'pending' || cancelled()) return;
    const claimed = saved => saved?.status === 'pending' && saved.attempts === row.attempts;
    try {
      const card = buildManualNoticeCard(row.payload, workbenchOrigin(), rowUrl);
      if (!storage.transaction(() => {
        if (!claimed(ledger.get(id))) return false;
        const lead = current(id, row);
        if (!lead) return false;
        if (lead.owner?.id === row.payload.ownerId && target(lead.owner.id) === row.chatId) return true;
        ledger.set(id, { ...row, status: 'skipped', nextAttemptAt: null, lastError: '主责或群配置已变更' });
        return false;
      })) return;
      const messageId = await sendFeishuGroupText({ chatId: row.chatId, card, idempotencyKey: row.idempotencyKey });
      ledger.update(id, saved => claimed(saved) ? { ...row, status: 'sent', messageId, lastError: null, nextAttemptAt: null } : undefined);
    } catch {
      ledger.update(id, saved => claimed(saved) ? { ...row, lastError: '群播报未确认',
        nextAttemptAt: now() + Math.min(300_000, 15_000 * 2 ** Math.min(5, row.attempts - 1)) } : undefined);
      warn('群播报待重试');
    }
  }

  async function tick(stopped = () => false) {
    if (disabled() || stopped()) return;
    const due = storage.read(db => db.prepare(`SELECT key FROM documents WHERE namespace='manual-customer-notices'
      AND body->>'$.status'='pending' AND body->>'$.nextAttemptAt'<=? ORDER BY rowid LIMIT 20`).all(now()));
    for (const { key } of due) {
      if (stopped()) break;
      await deliver(key, stopped);
    }
  }

  function deleted(id) {
    if (disabled()) return;
    void Promise.resolve().then(() => aiTable.deleteRow(id, disabled)).catch(() => warn('总表删行未确认'));
  }
  // Pass through the synchronous table hook for the existing mobile route wiring.
  return { enqueue, tick, deleted, enqueueDeletion: aiTable?.enqueueDeletion };
}

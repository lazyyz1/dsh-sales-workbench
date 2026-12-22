import { bossAttendanceLabels } from '../boss-logic.js';
import { businessTimestamp, dueText, stageLabels } from '../customer-logic.js';
import { gradeBadge } from '../customer-presentation.js';
import { homePath } from '../router.js';
import { actionButton, actionLink, detailRow, element, readOnlyBanner } from '../ui.js';
import { chatSheet } from './chat-workspace.js';

// 老板汇总里的只读摘要抽屉：只读取和跳转，不放任何写按钮。

const bossFocusLimit = 8;

export function bossOwnerHref(personId) {
  return homePath + '?from=boss&scope=all&ownerId=' + encodeURIComponent(personId);
}

function bossDrawerLinks(...links) {
  const row = element('div', undefined, 'boss-drawer-links');
  row.append(...links);
  return row;
}

export function openBossMember({ member, board, signal, openCustomer }) {
  const name = member.name || member.personId;
  const sheet = chatSheet(name, signal);
  const list = element('dl');
  const add = (label, value) => { if (value != null && value !== '') list.append(detailRow(label, String(value))); };
  const activity = member.businessActivity || {};
  const upload = member.screenshotUpload;
  const sales = (board.bySales || []).find(row => row.personId === member.personId);
  const accounts = [...new Set((sales?.accounts || []).map(row => row.displayName).filter(Boolean))];
  if (member.attendance && member.attendance !== 'unknown') add('出勤', bossAttendanceLabels[member.attendance] || member.attendance);
  add('企微号', accounts.join('、'));
  if (Number.isFinite(sales?.customers)) add('池内客户', sales.customers + ' 位');
  if (Number.isFinite(sales?.p1Overdue)) add('逾期跟进', sales.p1Overdue + ' 位');
  if (Number.isFinite(activity.newCustomers)) add('新客', activity.newCustomers + ' 位');
  if (Number.isFinite(activity.followed)) add('跟进', activity.followed);
  if (Number.isFinite(activity.phoneCalls)) add('电话', activity.phoneCalls);
  if (upload && typeof upload === 'object') add('截图', '建议上传 ' + (upload.suggested ?? 0) + ' · 本周已传 ' + (upload.weekDone ?? 0));
  add('日报', member.daily);
  sheet.body.append(readOnlyBanner(), list);

  const focus = (board.focus || []).filter(row => row.personId === member.personId && row.id);
  if (focus.length && openCustomer) {
    const rows = element('div', undefined, 'boss-drawer-focus');
    rows.append(element('small', 'S/A 重点客户 ' + focus.length + ' 位' + (focus.length > bossFocusLimit ? '，先列 ' + bossFocusLimit + ' 位' : ''), 'detail-meta'));
    for (const row of focus.slice(0, bossFocusLimit)) {
      const open = element('button', undefined, 'boss-focus-open');
      open.type = 'button';
      open.append(gradeBadge(row.grade), element('span', row.name || '未命名客户'));
      open.addEventListener('click', () => { sheet.close(); openCustomer(row.id, row.name); });
      rows.append(open);
    }
    sheet.body.append(rows);
  }
  if (member.personId) sheet.body.append(bossDrawerLinks(actionLink('前往客户列表', bossOwnerHref(member.personId))));
  sheet.open();
}

export function openBossCustomer({ id, name, request, signal }) {
  const sheet = chatSheet(name || '客户摘要', signal);
  const content = element('div', undefined, 'boss-drawer-content');
  sheet.body.append(readOnlyBanner(), content);
  // 关掉抽屉就取消读取，迟到的结果不再写回。
  const reading = new AbortController();
  const leave = () => reading.abort();
  signal.addEventListener('abort', leave, { once: true });
  sheet.dialog.addEventListener('close', () => { signal.removeEventListener('abort', leave); leave(); });

  async function load() {
    content.replaceChildren(element('p', '正在读取客户摘要…', 'list-state'));
    try {
      const data = await request('/customers/' + encodeURIComponent(id), { signal: reading.signal });
      if (reading.signal.aborted) return;
      const customer = data?.customer;
      if (!customer || customer.id !== id) throw new Error('客户资料不一致，请重新读取。');
      sheet.heading.textContent = customer.name || name || '客户摘要';
      const badges = element('div', undefined, 'badges');
      badges.append(gradeBadge(customer.grade?.grade), element('span', stageLabels[customer.stage] || '待核对', 'status-badge neutral'));
      if (customer.contactRestricted) badges.append(element('span', '勿扰', 'status-badge warn'));
      const list = element('dl');
      list.append(
        detailRow('负责销售', customer.ownerName || '待认领'),
        detailRow('企微号', customer.wecomAccountName || '未记录'),
        detailRow('下一步', customer.nextStep?.trim() || '未安排'),
        detailRow('下次跟进', customer.nextFollowAt ? dueText(customer.nextFollowAt) : '未安排'),
      );
      if (data.portraitSummary) list.append(detailRow('画像', data.portraitSummary));
      const latest = (customer.events || [])[0];
      if (latest) list.append(detailRow('最近动态', businessTimestamp(latest.at) + ' · ' + (latest.text || '—')));
      const links = [actionLink('查看客户档案', homePath + 'c/' + encodeURIComponent(id) + '?from=boss')];
      if (customer.ownerId) links.push(actionLink('前往客户列表', bossOwnerHref(customer.ownerId)));
      content.replaceChildren(badges, list, bossDrawerLinks(...links));
    } catch (error) {
      if (reading.signal.aborted || error.code === 'PAGE_LEFT') return;
      const problem = element('p', error.message, 'form-error');
      problem.setAttribute('role', 'alert');
      content.replaceChildren(problem, bossDrawerLinks(actionButton('重试', load)));
    }
  }
  sheet.open();
  return load();
}

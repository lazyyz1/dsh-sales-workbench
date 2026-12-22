import { publicArchive } from './customer-finance.mjs';
import { contextHash } from './customer-ai-context.mjs';
import { customerGradeText } from './chat-grading.mjs';

import { projectPortrait } from './modules/crm-v2/portrait.mjs';
import { redactFollowupText } from './sales-grading.mjs';

export const richSectionHeadings = ['状态名片与画像', '沟通与电话纪要', 'AI 诊断与下一步约定', '相关链接', '人工与主管批注区'];

const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const fmtTime = value => !value ? '待确认' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value :
  Number.isFinite(Date.parse(value)) ? displayTime.format(new Date(value)) : '待确认';
const actionTypeLabel = value => ({ plan: '销售计划', internal: '内部安排', appointment: '客户已约定' })[value] || '待核';
const clamp = redactFollowupText;
const run = (content, style = {}) => ({ text_run: { content: String(content ?? ''), text_element_style: style } });
const boldRun = (content, extra = {}) => run(content, { bold: true, ...extra });
const linkRun = (content, url) => run(content, { link: { url: encodeURI(url) }, underline: true });

class BlockBuilder {
  constructor(prefix = 'b') {
    this.prefix = prefix;
    this.seq = 0;
    this.nodes = [];
    this.roots = [];
    this.images = [];
  }
  nextId(tag = '') {
    return this.prefix + '_' + (++this.seq) + (tag ? '_' + tag : '');
  }
  add(node, attachRoot = true) {
    this.nodes.push(node);
    if (attachRoot) this.roots.push(node.block_id);
    return node.block_id;
  }
  text(elements, attachRoot = true) {
    return this.add({ block_id: this.nextId(), block_type: 2, text: { elements: Array.isArray(elements) ? elements : [run(elements)], style: {} } }, attachRoot);
  }
  heading(level, content, attachRoot = true) {
    const type = level === 1 ? 3 : level === 2 ? 4 : 5;
    const key = 'heading' + level;
    return this.add({ block_id: this.nextId('h' + level), block_type: type, [key]: { elements: [run(content)], style: {} } }, attachRoot);
  }
  bullet(elements, attachRoot = true) {
    return this.add({ block_id: this.nextId(), block_type: 12, bullet: { elements: Array.isArray(elements) ? elements : [run(elements)], style: {} } }, attachRoot);
  }
  quote(elements, attachRoot = true) {
    return this.add({ block_id: this.nextId(), block_type: 15, quote: { elements: Array.isArray(elements) ? elements : [run(elements)], style: {} } }, attachRoot);
  }
  todo(elements, done = false, attachRoot = true) {
    return this.add({ block_id: this.nextId(), block_type: 17, todo: { elements: Array.isArray(elements) ? elements : [run(elements)], style: { done: Boolean(done) } } }, attachRoot);
  }
  divider(attachRoot = true) {
    return this.add({ block_id: this.nextId(), block_type: 22, divider: {} }, attachRoot);
  }
  image(slot, attachRoot = true) {
    const id = this.nextId('img_' + slot);
    this.images.push({ tempId: id, slot });
    return this.add({ block_id: id, block_type: 27, image: {} }, attachRoot);
  }
  callout({ emoji = 'pushpin', bg = 5, border = 5, childIds = [] }, attachRoot = true) {
    return this.add({
      block_id: this.nextId('callout'), block_type: 19,
      callout: { background_color: bg, border_color: border, emoji_id: emoji },
      children: childIds,
    }, attachRoot);
  }
  grid(columns, attachRoot = true) {
    const colIds = columns.map(col => this.add({
      block_id: this.nextId('col'), block_type: 25,
      grid_column: { width_ratio: col.ratio },
      children: col.childIds,
    }, false));
    return this.add({
      block_id: this.nextId('grid'), block_type: 24,
      grid: { column_size: colIds.length },
      children: colIds,
    }, attachRoot);
  }
  table(rows, columnWidths = [], attachRoot = true) {
    if (!rows.length || !rows[0].length) return null;
    const rowSize = rows.length;
    const colSize = rows[0].length;
    const cellIds = [];
    for (let r = 0; r < rowSize; r++) {
      for (let c = 0; c < colSize; c++) {
        const raw = rows[r][c];
        const elems = Array.isArray(raw) ? raw : r === 0 ? [boldRun(raw)] : [run(raw)];
        const textId = this.text(elems, false);
        const cellId = this.add({ block_id: this.nextId('cell'), block_type: 32, table_cell: {}, children: [textId] }, false);
        cellIds.push(cellId);
      }
    }
    return this.add({
      block_id: this.nextId('tbl'), block_type: 31,
      table: {
        property: {
          row_size: rowSize, column_size: colSize, header_row: true,
          ...(columnWidths.length === colSize ? { column_width: columnWidths } : {}),
        },
      },
      children: cellIds,
    }, attachRoot);
  }
  build() {
    return { childrenId: this.roots, descendants: this.nodes, images: this.images };
  }
}

export function buildRichOverviewBlocks(snapshot, { includeSummaryImage = false, includeJourneyImage = false } = {}) {
  const b = new BlockBuilder('ov');
  snapshot=publicArchive(snapshot);
  const { picture } = snapshot;
  const active = picture.purchases.find(item => item.id === picture.activePurchaseId) || picture.purchases[0];
  const grade = picture.customerGrade ? customerGradeText(picture.customerGrade) : active?.grade || picture.legacy?.grade || '待确认';
  const appointment = (picture.actions || []).filter(item => item.type === 'appointment' && item.state === 'pending' &&
    (!item.at || !snapshot.at || Date.parse(item.at) >= Date.parse(snapshot.at))).sort((a, b) => (a.at || '').localeCompare(b.at || ''))[0];
  const agreement = snapshot.minutes?.todos?.find(item => item.kind === 'confirmed');
  const tags = new Set(picture.systemTags || []);
  if (picture.transcribing) tags.add('待转写');
  if (picture.asrFailed) tags.add('转写待重试');
  if (!picture.contact.canFollow) tags.add('勿扰');
  const card = [
    ['负责人', snapshot.owner?.name], ['接待企微号', picture.wecomAccount],
    ['SABC', [grade, ...tags].join(' · ')], ['阶段', picture.crmStage || picture.stage],
    ['最近上传', fmtTime(picture.lastUploadedAt)],
    ['下次跟进约定', appointment ? [appointment.text, fmtTime(appointment.at)].join(' · ') :
      [agreement?.text, agreement?.due].filter(Boolean).join(' · ')],
  ].map(([label, value]) => b.text([boldRun(label + '：'), run(clamp(value || '待确认', 240))], false));
  b.callout({ childIds: card });
  const fields = picture.portrait || projectPortrait({ fields: picture.fields }).fields;
  const rows = [['字段', '当前值', '客户原话', '时间', '来源'], ...Object.values(fields).map(field => [
    field.label, clamp(field.value || '待确认', 400), clamp(field.quote || '待确认', 220), fmtTime(field.at),
    field.manual ? '人工' : field.value ? 'AI' : '待确认',
  ])];
  b.table(rows, [140, 180, 280, 150, 80]);
  if (includeSummaryImage && includeJourneyImage) {
    b.grid([{ ratio: 66, childIds: [b.image('summary', false)] }, { ratio: 34, childIds: [b.image('journey', false)] }]);
  } else if (includeSummaryImage) b.image('summary');
  else if (includeJourneyImage) b.image('journey');

  return b.build();
}

export function buildRichMemoUnitBlocks(unit, newDay) {
  unit=publicArchive(unit);
  const b = new BlockBuilder('m');
  if (newDay) b.heading(2, newDay);
  b.heading(3, clamp(unit.richTitle || unit.label, 90));
  if (unit.summary) {
    const sumText = b.text([boldRun('本轮纪要：'), run(clamp(unit.summary, 280))], false);
    b.callout({ emoji: 'memo', bg: 7, border: 7, childIds: [sumText] });
  }
  if (unit.metaLine) b.text([run(clamp(unit.metaLine, 220), { text_color: 7 })]);
  for (const fact of (unit.factsUpdated || []).slice(0, 4)) {
    b.bullet([boldRun('沉淀事实：'), run(clamp(fact, 180))]);
  }
  for (const item of (unit.quotes || []).slice(0, 8)) {
    b.quote([boldRun(item.prefix + ' · '), run(clamp(item.text, 300)), run(item.suffix ? '（' + item.suffix + '）' : '', { text_color: 7 })]);
  }
  for (const line of (unit.extraBullets || []).slice(0, 6)) {
    b.bullet([run(clamp(line, 260))]);
  }
  if (unit.review) {
    const r = unit.review;
    const items = [
      r.effective && b.text([boldRun('做得好：'), run(clamp(r.effective, 220))], false),
      r.gap && b.text([boldRun('可改进：'), run(clamp(r.gap, 220))], false),
      r.next && b.text([boldRun('下次建议（未执行）：'), run(clamp(r.next, 220))], false),
    ].filter(Boolean);
    if (items.length) b.callout({ emoji: 'sparkles', bg: 3, border: 3, childIds: items });
  }
  return b.build();
}

export function buildRichTodoAndLinksBlocks(snapshot, { rowUrl, workbenchUrl } = {}) {
  snapshot=publicArchive(snapshot);
  const b = new BlockBuilder('tl');
  const { picture, recommendation: advice, minutes } = snapshot;
  const conclusion = clamp(minutes?.tldr || snapshot.progress?.text || advice?.why || '待确认', 260);
  const judgment = picture.contact.canFollow ? clamp(advice ? [advice.label, advice.action].filter(Boolean).join(' · ') : '待确认', 240) : '勿扰，仅保留已确认约定与内部安排';
  b.text([boldRun('核心结论：'), run(conclusion)]);
  b.text([boldRun('跟进判断：'), run(judgment)]);
  const todos = [];
  for (const item of picture.actions || []) {
    const prefix = '[' + actionTypeLabel(item.type) + (item.blocked ? '·受联系限制' : '') + '] ';
    const suffix = [item.owner?.name, item.at ? fmtTime(item.at) : ''].filter(Boolean).join(' · ');
    todos.push({ text: prefix + item.text + (suffix ? '（' + suffix + '）' : ''), done: item.state === 'completed' });
  }
  for (const item of minutes?.todos || []) {
    if (!picture.contact.canFollow && item.kind === 'ai_suggestion') continue;
    const tag = item.kind === 'confirmed' ? '[客户已约定] ' : item.kind === 'sales_commitment' ? '[销售承诺] ' : '[AI建议·未执行] ';
    todos.push({ text: tag + item.text + (item.due ? '（' + item.due + '）' : ''), done: false });
  }
  if (!todos.length && advice && picture.contact.canFollow) {
    todos.push({ text: '[AI建议·未执行] ' + advice.action, done: false });
  }
  if (!todos.length) todos.push({ text: '暂无待办，后续有新进展时点击工作台手动整理更新', done: false });

  for (const item of todos.slice(0, 10)) b.todo([run(clamp(item.text, 240))], item.done);
  const linkSection = new BlockBuilder('lk');
  if (workbenchUrl) {
    linkSection.bullet([boldRun('销售工作台：'), linkRun('打开客户会话与原话依据', workbenchUrl)]);
  }
  if (rowUrl) {
    linkSection.bullet([boldRun('飞书客户主表：'), linkRun('查看多维表格客户原行', rowUrl)]);
  }
  linkSection.bullet([run('档案版本：' + String(snapshot.version || '').slice(0, 16) + ' · 最近同步 ' + fmtTime(snapshot.at), { text_color: 7 })]);

  return {
    todoPayload: b.build(),
    linkPayload: linkSection.build(),
    hash: contextHash([conclusion, judgment, todos, rowUrl || '', workbenchUrl || '']),
  };
}

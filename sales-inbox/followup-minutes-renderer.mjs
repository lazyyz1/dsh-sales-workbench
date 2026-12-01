import { contextHash } from './customer-ai-context.mjs';
import { customerGradeText } from './chat-grading.mjs';

export const richSectionHeadings = ['总结', '跟进纪要', '待办', '相关链接', '人工备注'];

const displayTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});
const fmtTime = value => !value ? '待确认' : /^\d{4}-\d{2}-\d{2}$/.test(value) ? value :
  Number.isFinite(Date.parse(value)) ? displayTime.format(new Date(value)) : '待确认';
const activeStatus = value => ({ open: '在谈', paused: '暂停', stopped: '停止联系', closed: '已关闭', won: '已成交' })[value] || '待判断';
const actionTypeLabel = value => ({ plan: '销售计划', internal: '内部安排', appointment: '客户已约定' })[value] || '待核';
const fieldText = value => value?.state === 'cleared' ? '已人工清空' : value?.value || '待确认';
const clamp = (value, max = 900) => String(value ?? '').replace(/\r\n|\r/g, '\n').trim().slice(0, max);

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
  const { picture, coverage, recommendation: advice, minutes } = snapshot;
  const active = picture.purchases.find(item => item.id === picture.activePurchaseId) || picture.purchases[0];
  const grade = picture.customerGrade ? customerGradeText(picture.customerGrade) :
    active?.gradeCleared ? '已清空' : active?.grade ? active.grade + ' 级' :
    picture.legacy?.grade ? picture.legacy.grade + ' 级（历史）' : '待判断';
  const contactText = picture.contact.stopped ? '停止联系' : picture.contact.description || (!picture.contact.canFollow ? '主动跟进受限' : '正常跟进');

  // 1. Meta subtitle line
  b.text([
    boldRun('负责人：'), run(snapshot.owner.name + '　｜　'),
    boldRun('当前阶段：'), run((picture.stage || '跟进中') + '　｜　'),
    boldRun('正式评级：'), run(grade + '　｜　'),
    boldRun('联系状态：'), run(contactText),
  ]);
  b.text([
    run('最近联系 ' + fmtTime(snapshot.lastSales) + ' · 最近回复 ' + fmtTime(snapshot.lastReply) +
      ' · 覆盖 ' + coverage.done + '/' + coverage.total + ' 组沟通（至 ' + fmtTime(coverage.through) + '）', { text_color: 7 }),
  ]);

  // 2. Top 1+3+2 Panoramic Summary Infographic (matches Feishu Smart Minutes top card)
  if (includeSummaryImage) {
    b.image('summary');
  } else {
    const c1 = b.text([boldRun('核心结论：'), run(clamp(minutes?.tldr || snapshot.progress?.text || advice?.why || '已建档，等待推进', 260))], false);
    const c2 = b.text([boldRun('跟进判断：'), run(advice ? advice.label + ' · ' + advice.action : '继续按需跟进')], false);
    b.callout({ emoji: 'pushpin', bg: 5, border: 5, childIds: [c1, c2] });
  }

  // 3. TL;DR executive paragraph
  const tldr = minutes?.tldr || [
    '客户「' + snapshot.name + '」当前处于' + (picture.stage || '跟进中') + '阶段',
    active ? '核心购买事项为「' + active.name + '」（' + grade + '）' : '',
    snapshot.progress?.text ? '最新进展：' + clamp(snapshot.progress.text, 140) : '',
    advice ? '系统建议：' + advice.label + '，' + advice.action : '',
  ].filter(Boolean).join('；') + '。';
  b.text([run(clamp(tldr, 480))]);

  // 4. Native Table 1: Purchase Items & Core Needs Breakdown
  if (picture.purchases.length) {
    const rows = [
      ['购买事项', '状态与评级', '需求 / 预算 / 决策', '卡点与建议'],
      ...picture.purchases.slice(0, 6).map(item => [
        item.name,
        activeStatus(item.restriction) + ' · ' + (item.gradeCleared ? '已清空' : item.grade ? item.grade + '级' : '待评') +
          (item.suggestion ? '（AI建议 ' + item.suggestion + '）' : ''),
        [
          '需求：' + fieldText(item.fields?.needs),
          '预算：' + fieldText(item.fields?.budget),
          '决策：' + fieldText(item.fields?.decision),
        ].join('；'),
        [(item.blockers || []).join('、') || '待核', item.next ? 'AI建议(未执行)：' + item.next : ''].filter(Boolean).join('；'),
      ]),
    ];
    b.table(rows, [140, 140, 260, 220]);
  }

  // 5. Structured Topics + Right Vertical Journey Flowchart (Feishu Native 2-Column Grid!)
  const leftIds = [];
  const topics = minutes?.topics?.length ? minutes.topics.slice(0, 5) : [
    {
      title: '客户画像与核心诉求',
      points: [
        picture.fields?.company?.value ? '机构/业务：' + picture.fields.company.value : '',
        '核心需求：' + fieldText(active?.fields?.needs || picture.fields?.needs),
        '预算与决策：' + fieldText(active?.fields?.budget || picture.fields?.budget) + ' / ' + fieldText(active?.fields?.decision || picture.fields?.decision),
      ].filter(Boolean),
    },
    ...(advice ? [{
      title: '跟进判断与卡点分析',
      points: [
        '当前判断：' + advice.label + '（' + advice.why + '）',
        '主要卡点：' + advice.blocker,
        '推进建议：' + advice.action,
        ...(advice.time ? ['关键节点：' + ({ activation: '建议激活日', review: '内部回看日', appointment: '已确认预约', plan: '已保存计划' })[advice.time.type] +
          ' ' + fmtTime(advice.time.at || advice.time.date)] : []),
      ],
    }] : []),
  ];
  for (const topic of topics) {
    leftIds.push(b.heading(3, clamp(topic.title, 48), false));
    for (const pt of (topic.points || []).slice(0, 5)) {
      if (pt) leftIds.push(b.bullet([run(clamp(pt, 220))], false));
    }
  }

  if (includeJourneyImage && leftIds.length) {
    const rightImg = b.image('journey', false);
    b.grid([
      { ratio: 66, childIds: leftIds },
      { ratio: 34, childIds: [rightImg] },
    ]);
  } else {
    for (const id of leftIds) b.roots.push(id);
  }

  // 6. Native Table 2: Recent Milestones Summary (matches Feishu Smart Minutes second table)
  const milestones = (minutes?.milestones?.length ? minutes.milestones.slice(0, 8) :
    (snapshot.publicationNotes || snapshot.notes || []).slice(-6).map(note => ({
      date: fmtTime(note.at).slice(0, 10),
      actor: (note.actors || []).slice(0, 2).join('、') || note.channel,
      summary: note.summary || note.correction?.text || note.results?.[0]?.text || note.customer?.[0]?.text || note.sales?.[0]?.text || '记录一次跟进',
    })));
  if (milestones.length) {
    b.heading(3, '关键沟通里程碑');
    b.table([
      ['时间节点', '渠道 / 参与人', '核心结论与推进变化'],
      ...milestones.map(m => [clamp(m.date, 24), clamp(m.actor, 40), clamp(m.summary, 180)]),
    ], [130, 150, 480]);
  }

  return b.build();
}

export function buildRichMemoUnitBlocks(unit) {
  const b = new BlockBuilder('m');
  b.heading(2, clamp(unit.richTitle || unit.label, 90));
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
  const b = new BlockBuilder('tl');
  const { picture, recommendation: advice, minutes } = snapshot;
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

  const todoIds = todos.slice(0, 10).map(item => b.todo([run(clamp(item.text, 240))], item.done));
  const linkSection = new BlockBuilder('lk');
  if (workbenchUrl) {
    linkSection.bullet([boldRun('销售工作台：'), linkRun('打开客户会话与原话依据', workbenchUrl)]);
  }
  if (rowUrl) {
    linkSection.bullet([boldRun('飞书客户主表：'), linkRun('查看多维表格客户原行', rowUrl)]);
  }
  linkSection.bullet([run('档案版本：' + String(snapshot.version || '').slice(0, 16) + ' · 最近同步 ' + fmtTime(snapshot.at), { text_color: 7 })]);

  return {
    todoPayload: { childrenId: todoIds, descendants: b.nodes },
    linkPayload: linkSection.build(),
    hash: contextHash([todos, rowUrl || '', workbenchUrl || '']),
  };
}

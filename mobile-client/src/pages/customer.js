import { bucketLabels, bucketReasons, businessTimestamp, createCustomerDetail, customerErrorAction, detailFieldText, endReasons, gradeMarks, gradeLabels, planRestriction, stageLabels, tagCaption } from '../customer-logic.js';
import { gradeBadge, statusBadge } from '../customer-presentation.js';
import { createEvidenceList, evidenceCoverageText, evidenceSide, evidenceSourceLabels, evidenceText, hasWeComEvidence } from '../evidence-logic.js';
import { actionButton, actionLink, detailRow, element, emptyState, loading, pageBack, toast } from '../ui.js';
import { homePath } from '../router.js';
import { customerEditor, editorTitles } from './customer-forms.js';
import { screenshotImport } from './screenshot-import.js';

const eventNames = { import: '客户入池', follow: '跟进记录', grade: '评级调整', 'grade-confirmed': '确认等级不变', 'grade-downgrade': '评级自动降级', 'queue-status': '跟进状态变更',
  handoff: '客户转交', assign: '客户分配', stage: '阶段变更', deal: '成交登记', note: '客户备注',
  'purchase-grade': '购买事项评级', 'purchase-fact': '购买信息更新', 'wecom-inherited': '企微客户接替',
  'wecom-transfer-failed': '企微接替失败', 'wecom-removed': '企微好友删除', 'wecom-restored': '企微好友恢复',
  'identity-claim': '客户身份认领', memo: '客户备注' };

export function customerTimeline(events) {
  const section = element('section', undefined, 'detail-card');
  section.append(element('h2', '最近动态'));
  if (!events.length) section.append(element('p', '暂无动态'));
  const list = element('ol', undefined, 'timeline');
  for (const event of events.slice(0, 20)) {
    const row = element('li');
    row.append(element('small', businessTimestamp(event.at) + ' · ' + (event.actor || '未记录操作人')),
      element('strong', eventNames[event.type] || (/[\u3400-\u9fff]/.test(event.type) ? event.type : '客户动态')),
      element('p', event.text || '未记录内容'));
    list.append(row);
  }
  section.append(list);
  return section;
}

export function customerPage({ id, request, signal: pageSignal, show, back, person }) {
  // 本页自己的取消范围：客户已不可见时终止，编辑框、读取和迟到的重绘都停下，避免再显示旧资料。
  const scope = new AbortController();
  const signal = scope.signal;
  if (pageSignal.aborted) scope.abort();
  else pageSignal.addEventListener('abort', () => scope.abort(), { once: true });
  // 聊天记录在页面内保留：编辑后重绘详情不重新拉取，也不收起。
  const evidence = createEvidenceList(request, id, signal);
  let evidenceOpen = false, evidencePages = 0;
  // 详情会因编辑等原因整页重绘：加载结果总是画进当前这块面板。
  let evidenceBody = null, renderEvidence = () => {};
  async function loadEvidence() {
    const first = !evidence.state.loaded;
    const list = evidenceBody?.querySelector('.evidence-list');
    const before = list ? list.scrollHeight : 0;
    const pending = evidence.load();
    renderEvidence();
    try {
      await pending;
      if (signal.aborted) return;
      evidencePages = Math.max(evidencePages, first ? 1 : evidencePages + 1);
      renderEvidence();
      // 往前补更早的记录时保持当前阅读位置。
      const now = evidenceBody?.querySelector('.evidence-list');
      if (now && !first && before) window.scrollBy(0, now.scrollHeight - before);
    } catch (error) {
      if (signal.aborted || error.code === 'PAGE_LEFT') return;
      // 客户已不可见时不能继续显示缓存的聊天，整页换成「不存在或无权查看」。
      if (customerErrorAction(error) === 'missing') return failure(error);
      renderEvidence(error);
    }
  }
  function evidencePanel() {
    const panel = element('details', undefined, 'detail-card evidence-panel');
    panel.open = evidenceOpen;
    const summary = element('summary');
    summary.append(element('h2', '聊天记录'));
    const body = element('div', undefined, 'evidence-body');
    panel.append(summary, body);
    evidenceBody = body;
    renderEvidence = render;
    function render(error) {
      const { messages, nextCursor, coverage, loaded, loading: busy } = evidence.state;
      const parts = [];
      if (coverage) parts.push(element('p', evidenceCoverageText[coverage] || '', 'coverage' + (coverage === 'partial' ? ' warn' : '')));
      if (loaded && nextCursor) {
        const more = actionButton(busy ? '正在加载…' : '更早的记录', () => loadEvidence());
        more.disabled = busy;
        more.classList.add('evidence-more');
        parts.push(more);
      }
      if (messages.length) {
        const list = element('ol', undefined, 'evidence-list');
        for (const message of messages) {
          const item = element('li', undefined, 'evidence-item ' + evidenceSide(message.direction));
          item.append(element('p', evidenceText(message), 'evidence-bubble pre-line'),
            element('small', businessTimestamp(message.occurredAt) + ' · ' + (evidenceSourceLabels[message.source] || '其他来源')));
          list.append(item);
        }
        parts.push(list);
      } else if (!loaded && !error) parts.push(element('p', '正在读取聊天记录…', 'list-state'));
      if (error) {
        const retry = actionButton('重试', () => loadEvidence());
        const box = element('div', undefined, 'coverage danger');
        box.append(element('p', error.message), retry);
        parts.push(box);
      }
      body.replaceChildren(...parts);
    }
    panel.addEventListener('toggle', () => {
      evidenceOpen = panel.open;
      if (panel.open && !evidence.state.loaded && !evidence.state.loading) loadEvidence();
    });
    if (evidence.state.loaded || evidenceOpen) render();
    return panel;
  }
  const model = createCustomerDetail(request, id, signal);
  let busy = false;
  let registered;
  const listButton = () => pageBack('回客户列表', back);
  function failure(error) {
    if (signal.aborted) return;
    const missing = customerErrorAction(error) === 'missing';
    if (missing) scope.abort();
    const state = missing ? emptyState('客户不存在或无权查看') : emptyState('客户详情加载失败', error.message);
    state.prepend(listButton());
    if (missing) show(state);
    else show(state, actionButton('重试', readDetail));
  }
  async function readDetail() {
    show(loading('正在加载客户详情…'));
    try {
      await model.load();
      if (!signal.aborted) draw();
    } catch (error) { failure(error); }
  }
  function edit(type, suggestion) {
    if (busy) return;
    let dealSaved = false;
    customerEditor({ type, card: model.detail.customer, signal, suggestion, async save(data, close) {
      if (data.openDeal) { close(); edit('deal'); return; }
      await submit(async () => {
        if (type === 'wake') return decide(suggestion, 'accept', data);
        if (type !== 'deal') return model.write('crm', data);
        // 从 AI 建议发起的成交带上建议签名，服务端在同一次登记里完成采纳
        const receipt = await model.write('deals', suggestion ? { ...data, suggestionSignature: suggestion.signature } : data);
        dealSaved = true;
        if (suggestion && !signal.aborted) {
          // 即使登记已清掉建议，后续错误也不能把已确认的成交变成待重试的登记。
          registered = { signature: suggestion.signature, dealId: receipt.deal.id };
          // 旧服务端不认签名时才补一次采纳，且只在建议还在时补
          if (receipt.suggestionResolved === undefined && receipt.customer?.aiPendingSuggestion?.signature === suggestion.signature) {
            await decide(suggestion, 'accept', { dealId: receipt.deal.id });
          }
        }
      }, close, type === 'deal' ? '成交已登记' : '已保存', true, () => dealSaved);
    } });
  }
  function decide(suggestion, decision, fields = {}) {
    return model.write('crm/suggestion', { signature: suggestion.signature, decision, ...fields });
  }
  async function submit(task, close, success, inForm = false, isDealSaved = () => false) {
    if (busy) return;
    busy = true;
    let showCustomer = true;
    draw();
    try {
      await task();
      if (signal.aborted) return;
      close?.();
      draw();
      toast(success);
      // 回执是 Card，时间线只在 Detail 中提供。
      try { await model.load(); }
      catch (error) {
        if (customerErrorAction(error) === 'missing') { showCustomer = false; failure(error); return; }
        if (!signal.aborted) toast(success + '，最近动态暂未刷新。');
      }
    } catch (error) {
      if (signal.aborted) return;
      const action = customerErrorAction(error);
      const dealSaved = isDealSaved();
      if (!model.detail || action === 'missing') {
        showCustomer = false;
        close?.();
        failure(error);
        if (dealSaved) toast('成交已登记，请勿重复登记。');
        return;
      }
      const message = error.code === 'VERSION_CONFLICT' ? '客户已被更新，已刷新' : error.message;
      if (dealSaved || action === 'refreshDetail') close?.();
      else if (inForm) throw error;
      toast((dealSaved ? '成交已登记。' : '') + message);
    } finally {
      busy = false;
      if (!signal.aborted && showCustomer && model.detail) draw();
    }
  }
  function suggestionCard(suggestion) {
    const box = element('section', undefined, 'detail-card soft-card suggestion-card');
    const title = element('h2', undefined, 'card-heading');
    title.append(element('span', 'AI 建议', 'ai-label'), element('span', suggestion.type === 'grade' ? 'AI 建议改为 ' + suggestion.grade + ' 级' : stageLabels[suggestion.type] || '待确认'));
    box.append(title);
    if (suggestion.reason || !suggestion.quote) box.append(element('p', endReasons[suggestion.reason] || suggestion.reason || '暂无判断依据'));
    if (suggestion.quote) box.append(element('blockquote', '“' + suggestion.quote + '”'));
    if (suggestion.wakeAt) box.append(element('p', '建议唤醒日 · ' + suggestion.wakeAt));
    const accept = actionButton('采纳', () => {
      if (suggestion.type === 'sleeping') return edit('wake', suggestion);
      if (suggestion.type === 'won' && registered?.signature !== suggestion.signature) return edit('deal', suggestion);
      const fields = suggestion.type === 'won' ? { dealId: registered.dealId } : {};
      submit(() => decide(suggestion, 'accept', fields), null, '已采纳');
    });
    const dismiss = actionButton('忽略', () => submit(() => decide(suggestion, 'dismiss'), null, '已忽略'));
    accept.classList.add('primary');
    accept.disabled = dismiss.disabled = busy || !suggestion.signature;
    if (!suggestion.signature) box.append(element('p', '建议缺少签名，暂时无法确认。'));
    const actions = element('div', undefined, 'inline-actions');
    actions.append(accept, dismiss);
    box.append(actions);
    return box;
  }
  function editButton(type, label) {
    const button = actionButton(label, () => edit(type));
    button.disabled = busy || (type === 'plan' && Boolean(planRestriction(model.detail.customer)));
    if (label === '改') button.setAttribute('aria-label', '修改' + ({ stage: '阶段', plan: '跟进计划', grade: '评级', tags: '标签' })[type]);
    if (type === 'deal') button.classList.add('primary');
    return button;
  }
  function statusCard(card) {
    const section = element('section', undefined, 'detail-card');
    const rows = element('dl');
    const bucket = card.actionBucket;
    const tags = card.tags.map(tag => tagCaption(tag.kind) + ' · ' + tag.value).join('，');
    rows.append(
      detailRow('阶段', stageLabels[card.stage], editButton('stage', '改')),
      detailRow('评级', (gradeLabels[card.grade.grade] || '待评估') + (card.grade.decayed ? ' · 已降级' : ''), editButton('grade', '改')),
      detailRow('待办分组', bucketLabels[bucket.bucket]),
      detailRow('分组原因', bucketReasons[bucket.reason] || bucket.reason),
      card.stage === 'sleeping' ? detailRow('唤醒日', detailFieldText('wakeAt', card.wakeAt))
        : detailRow('下次跟进日', detailFieldText('nextFollowAt', card.nextFollowAt)),
      detailRow('下一步', detailFieldText('nextStep', card.nextStep), editButton('plan', '改')),
      detailRow('标签', detailFieldText('tags', tags), editButton('tags', '改')),
    );
    if (!card.terminalType && /^[SABC]$/.test(card.grade.grade)) {
      const confirm = actionButton('确认等级不变', () => submit(() => model.write('crm/confirm-grade', {}), null, '已确认等级'));
      confirm.disabled = busy;
      rows.append(detailRow('等级复核', card.grade.decayed || '', confirm));
    }
    if (card.terminalReason) rows.append(detailRow('结案原因', endReasons[card.terminalReason]
      || ({ legacy_closed: '旧系统已结束（原因未记录）', pc_closed: '在旧版工作台手动结束（未选原因）' })[card.terminalReason] || card.terminalReason));
    if (card.contactRestricted) rows.append(detailRow('联系许可', '限制联系'));
    section.append(element('h2', '客户状态'), rows);
    return section;
  }
  function draw() {
    const { customer, evidenceCoverage } = model.detail;
    const state = emptyState(customer.name || '未命名客户');
    state.className = 'crm-page customer-detail';
    const title = element('div', undefined, 'card-heading detail-heading');
    title.append(state.querySelector('h1'), gradeBadge(customer.grade.grade), ...gradeMarks(customer.grade).map(label => element('span', label, 'attention')), statusBadge(customer.actionBucket.bucket));
    // 详情接口只给负责人编号：本人显示姓名，其他人不展示编号。
    const meta = [detailFieldText('source', customer.source), '入池 ' + detailFieldText('enteredAt', customer.enteredAt)];
    if (person?.id && customer.ownerId === person.id) meta.push('负责人 ' + (person.name || '我'));
    state.append(listButton(), title, element('p', meta.join(' · '), 'detail-meta'));
    if (evidenceCoverage === 'none') state.append(element('p', '还没有聊天记录，判断仅供参考。沟通多的客户可以在「聊天记录」里上传截图。', 'coverage'));
    if (customer.aiPendingSuggestion) state.append(suggestionCard(customer.aiPendingSuggestion));
    if (customer.gradeSuggestion) state.append(suggestionCard(customer.gradeSuggestion));
    // 非企微客户没有会话存档：不显示聊天记录；问军师仍可用（只能粘贴聊天，不能上传截图）。
    const wecom = hasWeComEvidence(id);
    state.append(statusCard(customer), customerTimeline(customer.events || []));
    if (wecom) {
      // 聊天记录只来自销售上传的截图：上传入口放在面板外，折叠时也看得到；保存后展开并从头重读
      const panel = evidencePanel();
      state.append(screenshotImport({ request, customerId: id, customerName: customer.name, signal, onSaved() {
        evidence.reset();
        evidenceOpen = true;
        panel.open = true;
        void loadEvidence();
      } }), panel);
    }
    const menu = element('details', undefined, 'customer-actions');
    menu.append(element('summary', '客户操作', 'action'));
    const group = element('div', undefined, 'operation-grid');
    const restriction = planRestriction(customer);
    for (const type of ['stage', 'plan', 'grade', 'tags', 'deal']) {
      group.append(editButton(type, editorTitles[type]));
    }
    menu.append(group);
    if (restriction) menu.append(element('p', restriction));
    // 问 AI 军师：粘贴聊天或上传截图分析，和企微侧边栏同一套流程。
    const coach = actionLink('问 AI 军师', homePath + 'c/' + encodeURIComponent(id) + '/coach', true);
    // 记下阅读位置，从军师返回时回到原处。
    // 聊天记录展开着时连同已读页数一起记下：返回后先补回这些页，否则文档变短，滚不回原位。
    coach.addEventListener('click', () => history.replaceState({ ...history.state, detailScrollY: window.scrollY,
      detailEvidencePages: evidenceOpen ? evidencePages : 0 }, ''));
    const actions = [coach];
    if (customer.terminalType === 'won') actions.push(actionLink('成交交接', homePath + 'c/' + encodeURIComponent(id) + '/handoff'));
    actions.push(menu);
    show(state, ...actions);
    if (restoreY !== null) {
      const y = restoreY;
      restoreY = null;
      if (restorePages > 0 && wecom) restoreEvidence(restorePages).then(() => { if (!signal.aborted) window.scrollTo(0, y); });
      else window.scrollTo(0, y);
    }
  }
  async function restoreEvidence(pages) {
    // 依次补回离开前已读的页（共用同一次在途请求），失败就停在已有内容上。
    while (!signal.aborted && evidencePages < pages && (!evidence.state.loaded || evidence.state.nextCursor)) {
      const before = evidencePages;
      await loadEvidence();
      if (evidencePages === before) break;
    }
  }
  let restoreY = Number.isFinite(history.state?.detailScrollY) ? history.state.detailScrollY : null;
  const restorePages = Number.isInteger(history.state?.detailEvidencePages) ? history.state.detailEvidencePages : 0;
  if (restorePages > 0) evidenceOpen = true;
  if (restoreY !== null) {
    const { detailScrollY, detailEvidencePages, ...rest } = history.state;
    history.replaceState(Object.keys(rest).length ? rest : null, '');
  }
  window.scrollTo(0, 0);
  readDetail();
}

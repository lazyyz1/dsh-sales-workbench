const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
const time = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Singapore', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const day = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Singapore', year: 'numeric', month: 'long', day: 'numeric'});
const chartDate = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Singapore', year: 'numeric', month: '2-digit', day: '2-digit'});
const chartDay = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Singapore', month: 'numeric', day: 'numeric'});
const today = day.format(new Date());
const fmt = (formatter, value) => Number.isFinite(Date.parse(value)) ? formatter.format(new Date(value)) : '';
const briefDate = value => {
  const date = fmt(day, value);
  return date === today ? fmt(time, value) : date;
};
const draftCache = new Map();

const nativeMarkup = '<p id="notice" class="notice" role="status" hidden></p>' +
  '<nav class="compact-nav" aria-label="工作区"><button type="button" data-pane="conversation" aria-pressed="true">聊天</button><button type="button" data-pane="assistant" aria-pressed="false">分析</button></nav>' +
  '<div class="desk-grid" data-pane="conversation"><section id="conversation" class="conversation-pane" aria-label="聊天与跟进"></section>' +
  '<aside class="assistant-pane" aria-label="聊单分析"><div class="assistant-tabs" id="assistant-tabs" role="tablist" aria-label="聊单工具">' +
  [['portrait','客户画像'],['reply','回复建议'],['review','主管复盘'],['cases','案例库']].map(([id, label]) =>
    '<button type="button" role="tab" id="tab-' + id + '" data-tab="' + id + '" aria-controls="analysis">' + label + '</button>'
  ).join('') + '</div><div id="analysis" class="assistant-content" role="tabpanel" tabindex="0"></div></aside></div>' +
  '<dialog id="dialog"><div id="dialog-content"></div></dialog>';

export function mountChatWorkspace(root, { actor = 'manager', leadId = '', embedded = false, chatEndpoint = '/api/sales/chat-workspace' } = {}) {
  const lifecycle = new AbortController();
  const byId = id => root.querySelector('#' + id);
  if (embedded) {
    root.classList.add('sales-chat', 'sales-chat-embedded');
    root.innerHTML = nativeMarkup;
  }
  const state = {
    actor,
    leadId,
    data: null,
    filter: 'all',
    query: '',
    tab: embedded ? 'portrait' : 'reply',
    selectedMessage: '',
    selectedAnalysis: new Map(),
    drafts: draftCache,
    busy: '',
  };
  const grid = root.querySelector('.desk-grid');
  const dialog = byId('dialog');
  const roleSelect = byId('role');
  const active = () => state.data?.active;
  const analysisFor = kind => {
    const list = active()?.[kind + 'History'] || [];
    return list.find(item => state.selectedAnalysis.get(state.leadId + ':' + kind) === item.id) || list[0];
  };

  function notify(message, error = false) {
    if (lifecycle.signal.aborted) return;
    const element = byId('notice');
    element.dataset.tone = error ? 'error' : 'info';
    element.textContent = message;
    element.hidden = !message;
  }

  function mobilePane(name) {
    grid.dataset.pane = name;
    root.querySelectorAll('[data-pane]:is(button)').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.pane === name));
    });
  }

  function rememberDraft() {
    const id = analysisFor('reply')?.id;
    const field = byId('draft-text');
    const scope = active()?.draftScope;
    if (!id || !field || !scope) return;
    const key = 'dsh-sales-draft:' + scope + ':' + id;
    state.drafts.set(key, field.value);
    try { localStorage.setItem(key, field.value); } catch { /* temporary session copy remains */ }
  }

  function savedDraft(result) {
    const scope = active()?.draftScope;
    if (!scope) return result.draft;
    const key = 'dsh-sales-draft:' + scope + ':' + result.id;
    try { return localStorage.getItem(key) ?? state.drafts.get(key) ?? result.draft; }
    catch { return state.drafts.get(key) ?? result.draft; }
  }

  function api(parameters, options) {
    const query = new URLSearchParams({ actor: state.actor, ...parameters });
    return fetch(chatEndpoint + '?' + query, { ...options, signal: lifecycle.signal }).then(async response => {
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('工作台会话已过期，请重新打开页面');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '操作暂时不可用');
      return data;
    });
  }

  function applyData(data) {
    state.data = data;
    state.leadId = data.active?.id || '';
    if (!data.active?.messages.some(item => item.id === state.selectedMessage)) state.selectedMessage = '';
  }

  async function load(leadId = state.leadId, { jump = false, actor = state.actor } = {}) {
    if (state.busy) return;
    const previousActor = state.actor;
    const previousMessage = state.selectedMessage;
    rememberDraft();
    state.actor = actor;
    state.busy = 'load';
    if (leadId !== state.leadId || actor !== previousActor) state.selectedMessage = '';
    if (actor !== 'manager' && state.tab === 'review') state.tab = 'reply';
    notify('');
    paint();
    try {
      applyData(await api({ lead: leadId }));
      if (jump) mobilePane('conversation');
    } catch (error) {
      state.actor = previousActor;
      state.selectedMessage = previousMessage;
      notify(error.message, true);
    } finally {
      state.busy = '';
      paint();
    }
  }

  async function action(command, fields = {}) {
    if (state.busy) return;
    rememberDraft();
    state.busy = command;
    notify('');
    const dialogError = byId('dialog-error');
    const submit = dialog.querySelector('button[type="submit"]');
    if (dialogError) dialogError.textContent = '';
    if (submit) submit.disabled = true;
    paint({ conversation: false });
    try {
      const data = await api({}, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: command, leadId: state.leadId, ...fields }),
      });
      if (command === 'case-draft' && fields.preview) {
        const form = dialog.querySelector('[data-form="case-draft"]');
        for (const [key, value] of Object.entries(data.draft)) {
          if (!form.elements.namedItem(key).value.trim() || ['situation', 'actionText', 'lesson'].includes(key) &&
              form.elements.namedItem(key).value === form.elements.namedItem(key).defaultValue) {
            form.elements.namedItem(key).value = value;
          }
        }
        return;
      }
      applyData(data);
      if (['portrait', 'reply', 'review'].includes(command)) state.selectedAnalysis.delete(state.leadId + ':' + command);
      if (!lifecycle.signal.aborted && dialog.open) dialog.close();
      if (command === 'case-draft') { state.tab = 'cases'; notify('案例草稿已保存，审核后可发布。'); }
      if (command === 'case-publish') notify('案例已发布，可用于后续回复建议。');
      if (command === 'case-withdraw') notify('案例已撤回。');
      if (command === 'bind') notify('聊天已关联到当前客户。');
    } catch (error) {
      if (dialog.open && dialogError) dialogError.textContent = error.message;
      else notify(error.message, true);
    } finally {
      state.busy = '';
      if (submit) submit.disabled = false;
      paint();
    }
  }

  function avatar(name, index = 0) {
    return `<span aria-hidden="true" class="client-avatar" data-tone="${index % 4}">${escapeHtml(Array.from(name || '客')[0])}</span>`;
  }

  function paintClients() {
    if (!state.data || !byId('clients')) return;
    const query = state.query.trim().toLocaleLowerCase();
    const list = state.data.customers.filter(item =>
      (state.filter === 'all' || item.bound === (state.filter === 'connected')) &&
      (!query || [item.name, item.owner, item.source].some(value => String(value || '').toLocaleLowerCase().includes(query))));
    byId('client-count').textContent = list.length + ' 位';
    byId('clients').innerHTML = list.length ? list.map((item, index) => `
      <button type="button" class="client-row" data-lead="${escapeHtml(item.id)}" aria-pressed="${item.id === state.leadId}" ${state.busy ? 'disabled' : ''}>
        ${avatar(item.name, index)}
        <span class="row-copy">
          <span class="row-title"><strong>${escapeHtml(item.name)}</strong><time datetime="${escapeHtml(item.lastAt)}">${escapeHtml(briefDate(item.lastAt))}</time></span>
          <span class="row-meta">${escapeHtml(item.owner)} · ${escapeHtml(item.bound ? item.stage : '待关联聊天')}</span>
        </span>
      </button>`).join('') : '<p class="empty">' + (query ? '没有符合搜索条件的客户。' : '此处暂无客户。') + '</p>';
  }

  function paintConversation() {
    const node = byId('conversation');
    if (!active()) {
      node.innerHTML = '<p class="empty">' + (state.data ? '请选择一位客户。' : '正在载入聊天与跟进…') + '</p>';
      return;
    }
    const lead = active();
    const scrollNode = byId('timeline');
    const prior = scrollNode?.dataset.lead === lead.id ? scrollNode.scrollTop : null;
    const rows = [...lead.messages.map(item => ({ message: item, at: item.at })),
      ...lead.followups.map(item => ({ followup: item, at: item.at }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let lastDay = '';
    const thread = rows.map(row => {
      const date = fmt(day, row.at);
      const clock = fmt(time, row.at);
      const divider = date && date !== lastDay ? `<div class="day-divider">${date === today ? '今天 · ' : ''}${escapeHtml(date)}</div>` : '';
      lastDay = date;
      if (row.followup) return divider + `<article class="follow-note"><h3>跟进记录 · ${escapeHtml(row.followup.author)} · ${clock}</h3>
        <p>${escapeHtml(row.followup.text)}</p>
        ${row.followup.nextAt ? '<p class="muted">下次跟进 ' + escapeHtml(row.followup.nextAt) + '</p>' : ''}</article>`;
      const msg = row.message;
      const outgoing = msg.direction === 'outgoing';
      const timestamp = (date + ' ' + clock).trim();
      return divider + `<div class="conversation-turn ${outgoing ? 'outgoing' : 'incoming'}">
        <div class="message-meta"><span>${outgoing ? '销售' : '客户'}</span><time datetime="${escapeHtml(msg.at)}">${escapeHtml(timestamp)}</time></div>
        <button type="button" class="message${msg.kind === 'placeholder' ? ' message-placeholder' : ''}" data-message="${escapeHtml(msg.id)}" aria-pressed="${msg.id === state.selectedMessage}">${escapeHtml(msg.text || '【' + (msg.type || '非文字消息') + '】')}</button>
      </div>`;
    }).join('');
    node.innerHTML = `
      <header class="conversation-head">
        <div class="conversation-person">
          ${avatar(lead.name)}
          <div><h2>${escapeHtml(lead.name)}</h2><p class="conversation-meta">负责人 ${escapeHtml(lead.owner)} · ${escapeHtml(lead.source || '企微')}</p></div>
        </div>
        <div class="head-actions">
          ${embedded ? '<button type="button" class="button secondary" data-command="refresh">刷新</button>' : ''}
          ${lead.stage ? '<span class="chip quiet">' + escapeHtml(lead.stage) + '</span>' : ''}
          ${state.actor === 'manager' && !lead.bound ? '<button type="button" class="button secondary" data-command="bind">关联会话</button>' : ''}
        </div>
      </header>
      <div class="conversation-sub">
        <span>${lead.bound ? '企微单聊 · ' + lead.count + ' 条消息' : '待关联企微会话'}${lead.count > lead.messages.length ? ' · 显示最近 ' + lead.messages.length + ' 条' : ''}</span>
        <span>${lead.nextAt ? '下次跟进 ' + escapeHtml(lead.nextAt) : lead.bound ? '最后消息 ' + escapeHtml(fmt(day, lead.lastAt) + ' ' + fmt(time, lead.lastAt)) : ''}</span>
      </div>
      <div id="timeline" class="timeline" data-lead="${escapeHtml(lead.id)}" aria-label="消息时间线">        ${thread || '<p class="empty">暂无聊天。请等待企微归档采集及会话关联。</p>'}
      </div>
      <div class="conversation-foot">
        <p id="selection-label"></p>
        <div class="actions">
          <button type="button" class="button plain" id="clear-focus" data-command="clear" hidden>清除</button>
          ${state.actor === 'manager' && lead.bound ? '<button type="button" class="button plain" data-command="bind">调整关联</button>' : ''}
          <button type="button" class="button secondary analysis-mobile-entry" data-command="to-analysis">看分析</button>
        </div>
      </div>`;
    const timeline = byId('timeline');
    timeline.scrollTop = prior ?? (rows.length > 8 ? timeline.scrollHeight : 0);
    paintSelection();
  }

  function paintSelection() {
    const msg = active()?.messages.find(item => item.id === state.selectedMessage);
    const label = byId('selection-label');
    if (label) label.textContent = msg
      ? '已选 ' + fmt(day, msg.at) + ' ' + fmt(time, msg.at) + ' 的消息。'
      : active()?.bound ? '选中一条消息，可针对这句话生成建议。' : '关联后的聊天会显示在这里。';
    if (byId('clear-focus')) byId('clear-focus').hidden = !msg;
    byId('conversation').querySelectorAll('[data-message]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.message === state.selectedMessage));
    });
  }

  function getEvidence(result) {
    const messages = new Map(active()?.messages.map(item => [item.id, item]));
    const buttons = (result.evidence || []).map(id => {
      const item = messages.get(id);
      return item ? `<button class="evidence-button" type="button" data-evidence="${escapeHtml(id)}">${escapeHtml(fmt(day, item.at) + ' ' + fmt(time, item.at))} · ${item.direction === 'outgoing' ? '销售' : '客户'}</button>` : '';
    }).filter(Boolean);
    return buttons.length ? `<details class="workspace-fold"><summary>对话依据 <span>${buttons.length} 条</span></summary><div class="evidence-list">${buttons.join('')}</div></details>` : '';
  }

  function caseReferences(items) {
    if (!items.length) return '';
    return `<div class="analysis-block"><h3>可参考的团队案例</h3><div class="evidence-list">
      ${items.map(item => `<button type="button" class="evidence-button" data-case-link="${escapeHtml(item.id)}">${escapeHtml(item.title)}</button>`).join('')}
    </div></div>`;
  }

  function feishuReferences(result) {
    if (typeof result.feishuDocumentsRead !== 'number') return '';
    const read = result.feishuDocumentsRead;
    const items = result.feishuReferences || [];
    const status = read < 2
      ? (read ? '只读到 1 篇飞书资料。' : '飞书资料暂不可读。')
      : items.length ? '' : result.feishuMatched ? '本次建议未引用飞书资料。' : '已核对两篇文档，本轮没有相关段落。';
    return '<section class="analysis-block" aria-label="飞书资料引用"><h3>飞书资料引用</h3>' +
      (status ? '<p class="muted">' + status + '</p>' : '') +
      items.map(item => '<article class="evidence-button"><a href="' + escapeHtml(item.url) +
        '" target="_blank" rel="noreferrer">' + escapeHtml(item.title + ' · ' + item.section) + '</a>' +
        '<p>' + escapeHtml(item.excerpt) + '</p></article>').join('') + '</section>';
  }

  const block = (label, content, className = 'analysis-block') => content
    ? `<div class="${className}"><h3>${label}</h3><p>${escapeHtml(content)}</p></div>` : '';

  function historySelector(history, result) {
    return history.length > 1 ? `<label class="history-field">分析记录
      <select id="analysis-history" aria-label="选择分析记录">${history.map((item, index) =>
        `<option value="${escapeHtml(item.id)}" ${item.id === result?.id ? 'selected' : ''}>${item.legacy ? '旧版 · ' : index === 0 ? '最新 · ' : ''}${escapeHtml((fmt(day, item.at) + ' ' + fmt(time, item.at)).trim() || '历史画像')}</option>`
      ).join('')}</select></label>` : '';
  }

  function renderAdvice(kind) {
    const lead = active();
    if (!lead) return '<p class="empty">选择客户后可查看分析。</p>';
    const replyMode = kind === 'reply';
    const result = analysisFor(kind);
    const history = lead[kind + 'History'] || [];
    const older = historySelector(history, result);
    const canGenerate = lead.messages.some(item => item.text) || (replyMode && lead.followups.length);
    const label = replyMode ? '生成回复' : '生成复盘';
    const isGenerating = state.busy === kind;
    const generate = `<button type="button" class="button ${result && replyMode ? 'secondary' : 'primary'}" data-command="${kind}" ${!canGenerate || state.busy ? 'disabled' : ''}>${isGenerating ? '分析中…' : result ? '重新' + label : label}</button>`;
    const header = `<div class="analysis-header"><h2>${replyMode ? '下一句怎么回' : '聊单复盘'}</h2>${result ? '<span class="muted">' + escapeHtml(briefDate(result.at)) + '</span>' : ''}</div>`;
    if (!result) return header + `<div class="analysis-placeholder">
      <p>${canGenerate ? (replyMode ? '根据当前聊天和跟进生成一段可编辑的回复。' : '从这段对话里找出有效做法、错过的信号和具体改法。') : '关联聊天后即可分析。'} </p>
      <div class="actions" style="margin-top:10px">${generate}</div></div>` + (replyMode ? caseReferences(lead.matchedCases) : '');
    const stale = result.stale ? '<p class="stale-note">聊天、跟进或可用案例已更新，可重新生成。</p>' : '';
    if (replyMode) {
      return header + older + stale + `<div class="draft-area"><label for="draft-text">可复制草稿</label><textarea id="draft-text" rows="4">${escapeHtml(savedDraft(result))}</textarea>
          <div class="actions"><button type="button" class="button primary" data-command="copy">复制回复</button>${generate}</div>
        </div>` + fold('回复思路', block('当前关注', result.summary) + block('怎么接', result.approach))
        + getEvidence(result) + feishuReferences(result) + fold('参考案例', caseReferences(result.references));
    }
    return header + older + stale + block('沟通局面', result.summary, 'highlight') + block('有效做法', result.strength)
      + block('可改进的地方', result.gap) + block('下次怎么做', result.approach)
      + block('示范回复', result.draft) + getEvidence(result)
      + `<div class="actions"><button class="button primary" type="button" data-command="case-form" ${state.busy ? 'disabled' : ''}>提名为案例</button>${generate}</div>`;
  }

  function fold(label, content) {
    return content ? `<details class="workspace-fold"><summary>${label}</summary><div class="fold-body">${content}</div></details>` : '';
  }

  function signal(label, value) {
    const level = ['低', '中', '高'].indexOf(value) + 1;
    return `<div class="portrait-signal" data-level="${level}">
      <div class="signal-caption"><span>${label}</span><strong>${level ? value : '待确认'}</strong></div>
      <div class="signal-scale" aria-hidden="true"><i></i><i></i><i></i></div>
    </div>`;
  }

  function conversationCharts(messages) {
    const chat = messages.filter(item => item.direction === 'incoming' || item.direction === 'outgoing');
    if (!chat.length) return '';
    const countClient = chat.filter(item => item.direction === 'incoming').length;
    const countSales = chat.length - countClient;
    const dateKey = value => fmt(chartDate, value);
    const dated = chat.filter(item => Number.isFinite(Date.parse(item.at)));
    const byDay = new Set(dated.map(item => dateKey(item.at))).size > 1;
    function buckets(minutes) {
      const groups = new Map();
      const ordered = [...dated].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      for (const item of ordered) {
        const clock = fmt(time, item.at);
        const [hour, minute] = clock.split(':');
        const label = byDay ? fmt(chartDay, item.at) : hour + ':' + String(Math.floor(Number(minute) / minutes) * minutes).padStart(2, '0');
        const key = dateKey(item.at) + (byDay ? '' : 'T' + label);
        const current = groups.get(key) || { label, client: 0, sales: 0 };
        current[item.direction === 'incoming' ? 'client' : 'sales'] += 1;
        current.last = item.id;
        groups.set(key, current);
      }
      return [...groups.values()];
    }
    const quarterHours = buckets(15);
    const unit = byDay ? '发言日' : quarterHours.length <= 1 ? '5 分钟' : '15 分钟';
    const allGroups = !byDay && quarterHours.length <= 1 ? buckets(5) : quarterHours;
    const groups = allGroups.slice(-6);
    const maximum = Math.max(...groups.map(row => row.client + row.sales), 1);
    const bars = groups.map(row => {
      const total = row.client + row.sales;
      const description = row.label + ' 客户 ' + row.client + ' 条，销售 ' + row.sales + ' 条';
      return `<button class="chat-pulse-column" type="button" data-evidence="${escapeHtml(row.last)}" title="${escapeHtml(description)}" aria-label="${escapeHtml(description + '，跳到该时段最后一条消息')}">
        <span class="chat-pulse-slot"><span class="chat-pulse-stack" style="--bar:${100 * total / maximum}%; --client-share:${100 * row.client / total}%"><span aria-hidden="true">${total}</span></span></span>
        <span class="chat-pulse-label" aria-hidden="true">${escapeHtml(row.label)}</span>
      </button>`;
    }).join('');
    return `<section class="chat-viz" aria-label="聊天数据图表">
      <figure class="chat-viz-composition">
        <figcaption>消息分布</figcaption>
        <div class="chat-viz-row">
          <div class="chat-message-ring" role="img" aria-label="共 ${chat.length} 条。客户 ${countClient} 条，销售 ${countSales} 条" style="--client-share:${100 * countClient / chat.length}%">
            <div class="chat-ring-label" aria-hidden="true"><strong>${chat.length}</strong><span>条消息</span></div>
          </div>
          <dl class="chat-viz-legend">
            <div><dt><i class="client-dot"></i>客户</dt><dd>${countClient}</dd></div>
            <div><dt><i class="sales-dot"></i>销售</dt><dd>${countSales}</dd></div>
          </dl>
        </div>
      </figure>
      ${bars ? `<figure class="chat-viz-pulse">
        <figcaption>沟通节奏 <small>${groups.length < allGroups.length ? '最近 ' + groups.length + ' 组 · ' : ''}按${unit}</small></figcaption>
        <div class="chat-pulse" style="--columns:${groups.length}">${bars}</div>
      </figure>` : ''}
    </section>`;
  }

  function renderPortrait() {
    const lead = active();
    if (!lead) return '<p class="empty">请选择客户。</p>';
    const result = analysisFor('portrait');
    const history = lead.portraitHistory || [];
    const canGenerate = lead.messages.some(item => item.text) || lead.followups.length;
    const button = '<button type="button" class="button secondary" data-command="portrait"' +
      (state.busy || !canGenerate ? ' disabled' : '') + '>' +
      (state.busy === 'portrait' ? '分析中…' : result && !result.legacy ? '更新画像' : '生成画像') + '</button>';
    const header = '<div class="analysis-header"><h2>客户画像</h2>' + button + '</div>';
    const charts = conversationCharts(lead.messages);
    if (!result) return header + charts + '<p class="analysis-placeholder">' + (canGenerate
      ? '用已关联的聊天和跟进生成画像。' : '先关联企微聊天，或记录一次跟进。') + '</p>';
    const profile = result.portrait;
    if (!profile) return header + '<p class="analysis-placeholder">请更新画像。</p>';
    const facts = [['预算', profile.budget], ['决策人', profile.decisionMaker]];
    const unknown = value => !value || /^(未提及|未明确|未知|待确认|不明确)[。.!！]?$/.test(value.trim());
    const confirmed = facts.filter(([, value]) => !unknown(value));
    const pending = facts.filter(([, value]) => unknown(value)).map(([name]) => name);
    const list = (label, items) => items.length ? '<div class="analysis-block"><h3>' + label + '</h3><ul class="portrait-list">' +
      items.map(item => '<li>' + escapeHtml(item) + '</li>').join('') + '</ul></div>' : '';
    const status = result.legacy ? '<p class="stale-note">旧版画像</p>'
      : result.stale ? '<p class="stale-note">有新资料</p>' : '';
    const next = result.approach && !unknown(result.approach)
      ? `<section class="portrait-next"><h3>建议下一步</h3><p>${escapeHtml(result.approach)}</p>
        <button class="button plain" type="button" data-tab="reply">查看回复建议 <span aria-hidden="true">›</span></button></section>` : '';
    const signals = `<section class="portrait-signals" aria-label="AI 判断">
      <h3>AI 判断</h3><div class="signal-pair">${signal('意向', profile.intent)}${signal('紧迫度', profile.urgency)}</div></section>`;
    const factsLine = confirmed.map(([name, value]) => '<span>' + name + ' · ' + escapeHtml(value) + '</span>')
      .concat(pending.length ? ['<span>待确认 · ' + pending.join('、') + '</span>'] : []).join('');
    const details = (result.summary ? block('概况', result.summary) : '') + list('需求', profile.needs)
      + list('顾虑', profile.objections) + list('话术参考', result.talkingPoints || []) + list('风险', result.risks || []);
    return header + historySelector(history, result) + status + charts + signals + next
      + (factsLine ? '<div class="portrait-facts-line">' + factsLine + '</div>' : '')
      + fold('需求与画像细节', details) + getEvidence(result);
  }

  function paintAssistant() {
    const container = byId('analysis');
    const role = state.actor;
    const cases = state.data?.cases || [];
    byId('tab-review').hidden = role !== 'manager';
    byId('assistant-tabs').querySelectorAll('[data-tab]').forEach(button => {
      const selected = button.dataset.tab === state.tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
    });
    container.setAttribute('aria-labelledby', 'tab-' + state.tab);
    if (state.tab !== 'cases') {
      container.innerHTML = state.tab === 'portrait' ? renderPortrait() : renderAdvice(state.tab);
      return;
    }
    container.innerHTML = `<div class="analysis-header"><h2>团队案例</h2><span class="muted">${cases.length} 条</span></div>`
      + (cases.length ? cases.map(item => {
        const captions = {published: '已发布', draft: '待审核', withdrawn: '已撤回'};
        const supervisorAction = item.status === 'published' ? 'case-withdraw' : 'case-publish';
        return `<article class="case-card" data-case="${escapeHtml(item.id)}" tabindex="-1">
          <div class="case-card-head"><h3>${escapeHtml(item.title)}</h3><span class="chip ${item.status === 'draft' ? 'warn' : ''}">${captions[item.status] || '待审核'}</span></div>
          <p><strong>${escapeHtml(item.outcome)}</strong> · ${escapeHtml(item.situation)}</p>
          <p><strong>处理</strong>　${escapeHtml(item.action)}</p>
          <p><strong>经验</strong>　${escapeHtml(item.lesson)}</p>
          <div class="case-tags">${escapeHtml(item.tags.join(' · '))}</div>
          ${role === 'manager' ? `<div class="actions"><button type="button" class="button secondary" data-command="${supervisorAction}" data-case-id="${escapeHtml(item.id)}" ${state.busy ? 'disabled' : ''}>${item.status === 'published' ? '撤回' : '审核并发布'}</button></div>` : ''}
        </article>`;
      }).join('') : '<p class="empty">暂无案例。主管可从聊单复盘提名一条。</p>');
  }

  function paint({ conversation = true } = {}) {
    if (lifecycle.signal.aborted) return;
    if (state.data && roleSelect) {
      roleSelect.innerHTML = state.data.roles.map(role => `<option value="${escapeHtml(role.id)}">${escapeHtml(role.name)}</option>`).join('');
      roleSelect.value = state.actor;
      roleSelect.disabled = Boolean(state.busy);
    }
    if (byId('reload')) byId('reload').disabled = Boolean(state.busy);
    paintClients();
    if (conversation) paintConversation();
    paintAssistant();
  }

  function chooseTab(tab) {
    if (tab === 'review' && state.actor !== 'manager') return;
    rememberDraft();
    state.tab = tab;
    paintAssistant();
  }

  function showDialog(title, body) {
    byId('dialog-content').innerHTML = `<section class="dialog-inner">
      <header class="dialog-head"><h2 id="dialog-title">${title}</h2>
        <button type="button" class="dialog-close" data-command="close" aria-label="关闭">×</button></header>
      <div class="dialog-body">${body}<p id="dialog-error" class="dialog-error" role="alert"></p></div></section>`;
    dialog.setAttribute('aria-labelledby', 'dialog-title');
    dialog.showModal();
  }

  function showBinding() {
    const lead = active();
    if (!lead) return;
    const choices = state.data.choices;
    showDialog('关联企微会话', `<p>给 ${escapeHtml(lead.name)} 选择对应的单聊。先核对消息片段和会话时间。</p>
      <form class="case-fields" data-form="bind">
        <label>归档会话<select name="conversationId" required><option value="">请选择</option>
          ${choices.map(item => `<option value="${escapeHtml(item.id)}" ${item.used ? 'disabled' : ''} ${item.id === lead.bindingId ? 'selected' : ''}>
            ${escapeHtml(item.name)} · ${escapeHtml(briefDate(item.lastAt))} · ${item.count} 条${item.used ? ' · 已关联' : ''}
          </option>`).join('')}</select></label>
        <div class="analysis-placeholder" id="candidate">选择会话后可预览。</div>
        <div class="actions"><button type="submit" class="button primary">保存关联</button></div>
      </form>`);
    const select = dialog.querySelector('select');
    select.addEventListener('change', readCandidate);
    if (select.value) readCandidate({ target: select });
  }

  async function readCandidate(event) {
    const select = event.target;
    const candidate = select.value;
    const node = byId('candidate');
    if (!candidate) { node.textContent = '选择会话后可预览。'; return; }
    node.textContent = '正在读取消息片段…';
    try {
      const { messages } = await api({ candidate });
      if (select.value !== candidate || !node.isConnected) return;
      node.innerHTML = messages.map(item =>
        `<p class="muted">${item.direction === 'outgoing' ? '销售' : '客户'} · ${escapeHtml(fmt(time, item.at))}　${escapeHtml(item.text)}</p>`
      ).join('') || '此会话暂无可预览消息。';
    } catch (error) {
      if (select.value === candidate) node.textContent = error.message;
    }
  }

  function showCaseForm() {
    const review = analysisFor('review');
    if (!review) return;
    showDialog('提名为案例', `<p>填写脱敏后的做法和经验。保存后进入案例库待审核。</p>
      <form class="case-fields" data-form="case-draft">
        <label>案例标题<input name="title" required maxlength="80" placeholder="例如 先核交付条件再回复客户"></label>
        <label>结果<select name="outcome" required><option>待确认</option><option>有推进</option><option>已成交</option><option>已流失</option></select></label>
        <label><input type="checkbox" name="confirmOutcome" value="yes"> 我已核实该业务结果</label>
        <label>客户场景<textarea name="situation" required maxlength="260">${escapeHtml((review.summary || '').slice(0,260))}</textarea></label>
        <label>当时怎么处理<textarea name="actionText" required maxlength="260">${escapeHtml((review.strength || '').slice(0,260))}</textarea></label>
        <label>下次可以怎么做<textarea name="lesson" required maxlength="320">${escapeHtml((review.approach || '').slice(0,320))}</textarea></label>
        <label>匹配关键词<input name="tags" required maxlength="100" placeholder="用逗号分隔，例如 交付, 排期"></label>
        <div class="actions"><button type="button" class="button secondary" data-command="case-suggest">生成案例草稿</button>
        <button type="submit" class="button primary">保存案例草稿</button></div>
      </form>`);
  }

  async function copyDraft() {
    const field = byId('draft-text');
    if (!field?.value.trim()) return;
    try {
      await navigator.clipboard.writeText(field.value);
      notify('已复制回复草稿。');
    } catch {
      field.focus();
      field.select();
      notify('已选中草稿，可按 Ctrl+C 复制。');
    }
  }

  root.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const data = button.dataset;
    if (data.lead) { void load(data.lead, { jump: true }); return; }
    if (data.pane) { mobilePane(data.pane); return; }
    if (data.tab) { chooseTab(data.tab); return; }
    if (data.filter) {
      state.filter = data.filter;
      byId('filters').querySelectorAll('button').forEach(item => item.setAttribute('aria-pressed', String(item === button)));
      paintClients();
      return;
    }
    if (data.message) { state.selectedMessage = data.message; paintSelection(); return; }
    if (data.evidence) {
      state.selectedMessage = data.evidence;
      mobilePane('conversation');
      paintSelection();
      const msg = byId('timeline')?.querySelector('[data-message="' + CSS.escape(data.evidence) + '"]');
      msg?.scrollIntoView({ block: 'nearest' });
      msg?.focus({ preventScroll: true });
      return;
    }
    if (data.caseLink) {
      chooseTab('cases');
      const item = byId('analysis').querySelector('[data-case="' + CSS.escape(data.caseLink) + '"]');
      item?.scrollIntoView({ block: 'nearest' });
      item?.focus({ preventScroll: true });
      return;
    }
    switch (data.command) {
      case 'clear': state.selectedMessage = ''; paintSelection(); break;
      case 'to-analysis':
        mobilePane('assistant');
        byId('tab-' + state.tab)?.focus({ preventScroll: true });
        break;
      case 'refresh': void load(); break;
      case 'portrait':
      case 'reply':
      case 'review': void action(data.command, { messageId: state.selectedMessage }); break;
      case 'copy': void copyDraft(); break;
      case 'bind': showBinding(); break;
      case 'case-form': showCaseForm(); break;
      case 'case-suggest': void action('case-draft', { preview: true, reviewId: analysisFor('review')?.id }); break;
      case 'case-publish':
      case 'case-withdraw': void action(data.command, { caseId: data.caseId }); break;
      case 'close': if (!state.busy) dialog.close(); break;
    }
  });

  dialog.addEventListener('cancel', event => { if (state.busy) event.preventDefault(); });
  dialog.addEventListener('submit', event => {
    event.preventDefault();
    const form = event.target;
    const fields = Object.fromEntries(new FormData(form));
    if (form.dataset.form === 'case-draft') fields.reviewId = analysisFor('review')?.id;
    void action(form.dataset.form, fields);
  });
  byId('assistant-tabs').addEventListener('keydown', event => {
    const tabs = Array.from(event.currentTarget.querySelectorAll('[data-tab]:not([hidden])'));
    const i = tabs.indexOf(event.target);
    if (i < 0) return;
    const offset = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
    if (!(offset || event.key === 'Home' || event.key === 'End')) return;
    event.preventDefault();
    const selected = event.key === 'Home' ? tabs[0] : event.key === 'End' ? tabs.at(-1) : tabs[(i + offset + tabs.length) % tabs.length];
    chooseTab(selected.dataset.tab);
    selected.focus();
  });
  byId('search')?.addEventListener('input', event => { state.query = event.target.value; paintClients(); });
  byId('analysis').addEventListener('input', event => { if (event.target.id === 'draft-text') rememberDraft(); });
  byId('analysis').addEventListener('change', event => {
    if (event.target.id !== 'analysis-history') return;
    rememberDraft();
    state.selectedAnalysis.set(state.leadId + ':' + state.tab, event.target.value);
    paintAssistant();
    byId('analysis-history')?.focus();
  });
  byId('reload')?.addEventListener('click', () => { void load(); });
  roleSelect?.addEventListener('change', () => { void load('', { actor: roleSelect.value }); });
  void load();
  return () => {
    rememberDraft();
    lifecycle.abort();
    root.replaceChildren();
  };
}

const standalone = document.querySelector('[data-chat-standalone]');
if (standalone) {
  const params = new URLSearchParams(location.search);
  mountChatWorkspace(standalone, { actor: params.get('actor') || 'manager', leadId: params.get('lead') || '' });
}

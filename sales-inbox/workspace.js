const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[char]));
// SF Symbols 风格线性图标：零依赖、aria-hidden、不含文字节点，不改变按钮 textContent。
const iconPaths = {
  portrait: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0',
  followup: 'M12 21a9 9 0 1 0-9-9M12 7v5l3 2M3 16v5h5',
  reply: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5zM12.5 8.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z',
  detail: 'M3.5 5.5h17v13h-17zM7.5 10a1.5 1.5 0 1 0 3 0 1.5 1.5 0 0 0-3 0M6.5 15c.6-1.4 1.6-2 2.5-2s1.9.6 2.5 2M14 10h3.5M14 13.5h3',
  review: 'M12 15a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8.8 13.8 7.5 21l4.5-2.5 4.5 2.5-1.3-7.2',
  sparkle: 'M11 3.5l1.6 4.4 4.4 1.6-4.4 1.6L11 15.5l-1.6-4.4L5 9.5l4.4-1.6zM18 14.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z',
  flame: 'M12 21c-3.9 0-6.5-2.6-6.5-6.2 0-2.9 1.8-4.9 3.4-6.4.3 1.9 1.1 2.9 2.3 3.4.4-3.3 1.6-5.9 4-7.8.5 3.1 3.8 5.6 3.8 10.5 0 3.8-3 6.5-7 6.5z',
  zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
  wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
  decision: 'M9.5 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM3.5 20a6 6 0 0 1 11 -3.3M15.5 16.5l2 2 3.5-4',
  building: 'M4.5 20.5v-16h9v16M13.5 9h6v11.5M7.5 8h3M7.5 11.5h3M7.5 15h3M3 20.5h18',
  users: 'M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 20a6.5 6.5 0 0 1 13 0M16 4.3a3.5 3.5 0 0 1 0 6.4M18.5 14.3A6.5 6.5 0 0 1 21.5 20',
  trend: 'M3.5 17 9 11.5l4 4 7.5-7.5M15 8h5.5v5.5',
  target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
  message: 'M20 11.5a7.5 7.5 0 0 1-11 6.6L4 19.5l1.4-4.6A7.5 7.5 0 1 1 20 11.5z',
  phone: 'M5.5 3.5h3.5l1.8 4.6-2.3 1.4a11 11 0 0 0 6 6l1.4-2.3 4.6 1.8v3.5a2 2 0 0 1-2.2 2A16.5 16.5 0 0 1 3.5 5.7a2 2 0 0 1 2-2.2',
  mic: 'M12 3.5a3 3 0 0 0-3 3V11a3 3 0 0 0 6 0V6.5a3 3 0 0 0-3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5v3',
  note: 'M6 3.5h8.5l3.5 3.5v13.5H6zM14 3.5V7.5h4M9 12h6M9 15.5h4',
  file: 'M6 3.5h8l4.5 4.5v12.5H6zM13.5 3.5v5h5M9 13h6.5M9 16.5h4.5',
  folder: 'M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4.5l2 2h7.5a1.5 1.5 0 0 1 1.5 1.5v9.5a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z',
  table: 'M3.5 5h17v14h-17zM3.5 10h17M3.5 14.5h17M9.5 10v9',
  lock: 'M6 10.5h12v10H6zM8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3',
  check: 'M5 12.5 9.5 17 19 7',
  checkCircle: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM8 12.3l2.7 2.7L16 9.8',
  circle: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16z',
  alert: 'M12 4 2.8 19.5h18.4zM12 10v4.3M12 17h.01',
  info: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v5M12 8h.01',
  arrow: 'M5 12h14M13 6l6 6-6 6',
  refresh: 'M19.5 10A7.5 7.5 0 0 0 6 6.6L4 8.5M4 4v4.5h4.5M4.5 14A7.5 7.5 0 0 0 18 17.4l2-1.9M20 20v-4.5h-4.5',
  copy: 'M9 9h11v11H9zM5 15H4V4h11v1',
  quote: 'M6 7h4v4c0 3.2-1.4 5-4 6M14 7h4v4c0 3.2-1.4 5-4 6',
  book: 'M4.5 5a1.5 1.5 0 0 1 1.5-1.5h13v14H6A1.5 1.5 0 0 0 4.5 19zM4.5 19a1.5 1.5 0 0 0 1.5 1.5h13M8.5 7.5h6',
  external: 'M14 4h6v6M20 4l-8.5 8.5M18 14v6H4V6h6',
  calendar: 'M4 5.5h16v15H4zM4 10h16M8.5 3v4M15.5 3v4',
  clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3.2 2',
  plus: 'M12 5v14M5 12h14',
  pencil: 'M4 20h4L19.5 8.5l-4-4L4 16zM13.5 6.5l4 4',
  close: 'M6 6l12 12M18 6 6 18',
  locate: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21',
  compare: 'M7 4v11M7 15a3 3 0 1 0 0 6 3 3 0 0 0 0-6zM17 20V9M17 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM10 7H7M14 17h3',
  spinner: 'M12 3a9 9 0 1 0 9 9',
  star: 'M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.8L12 16.8l-5.2 2.8 1-5.8-4.3-4.1 5.9-.8z',
  bulb: 'M9.5 18h5M10.5 21h3M12 3a6 6 0 0 0-3.6 10.8c.7.6 1.1 1.3 1.1 2.2h5c0-.9.4-1.6 1.1-2.2A6 6 0 0 0 12 3z',
  flag: 'M5.5 21V4h11l-2 4 2 4h-11',
  ban: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.7 5.7l12.6 12.6',
  tag: 'M3.5 12V3.5H12l8.5 8.5-8.5 8.5zM7.7 7.7h.01',
  video: 'M3.5 7h11.5v10H3.5zM15 10.5l5.5-3v9l-5.5-3',
  pin: 'M12 21s-6.5-5.8-6.5-11a6.5 6.5 0 0 1 13 0c0 5.2-6.5 11-6.5 11zM12 12a2.2 2.2 0 1 0 0-4.4 2.2 2.2 0 0 0 0 4.4z',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  upload: 'M12 15V4M7.5 8.5 12 4l4.5 4.5M4.5 15v5h15v-5',
  receipt: 'M6 3.5h12v17l-3-2-3 2-3-2-3 2zM9 8.5h6M9 12h6M9 15.5h3.5',
  shield: 'M12 3.5 5 6v5.5c0 4.3 3 7.6 7 9 4-1.4 7-4.7 7-9V6zM9 12l2.2 2.2L15.5 10',
  layers: 'M12 4 3 8.5l9 4.5 9-4.5zM3 13l9 4.5 9-4.5',
};
const icon = (name, size = 14) => '<svg class="ws-icon" width="' + size + '" height="' + size +
  '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="' +
  (iconPaths[name] || iconPaths.circle) + '"/></svg>';
const avatarTone = name => {
  let hash = 0;
  for (const char of String(name || '')) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
  return hash % 5;
};
const placeholderValue = value => !String(value ?? '').trim() ||
  /^(?:待补充|未提及|未明确|待确认|待核对|待安排|待判断|待核|暂无|尚无.*|时间待核)$/.test(String(value).trim());
const time = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'});
const day = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric'});
const chartDate = new Intl.DateTimeFormat('en-CA', {timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'});
const chartDay = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric'});
const chatDay = new Intl.DateTimeFormat('zh-CN', {timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', weekday: 'short'});
const today = () => day.format(new Date());
const fmt = (formatter, value) => Number.isFinite(Date.parse(value)) ? formatter.format(new Date(value)) : '';
const briefDate = value => {
  const date = fmt(day, value);
  return date === today() ? fmt(time, value) : date;
};
const draftCache = new Map();
const replyTargets = new Map();
const workspaceInstance = Symbol.for('dsh-sales-workbench.workspace-instance');
const evidenceText = value => String(value ?? '').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
const wordSegments = new Intl.Segmenter('zh-CN', { granularity: 'word' });
export function portraitEvidence(value, evidence, messageId) {
  if (messageId) return evidence.find(message => message.id === messageId);
  // The current API returns evidence for the whole portrait. Use a unique
  // overlap in an actual cited message and keep ambiguous quotes in the log.
  const phrase = evidenceText(value);
  const fragments = Array.from(phrase, (_, index) => phrase.slice(index, index + 4)).filter(part => part.length === 4);
  const terms = new Set([...wordSegments.segment(String(value ?? ''))]
    .filter(part => part.isWordLike && part.segment.length >= 2).map(part => evidenceText(part.segment)));
  const scores = evidence.map(message => {
    const source = evidenceText(message.text);
    const common = [...terms].filter(term => source.includes(term));
    return { message, score: fragments.some(part => source.includes(part)) ? 4 + common.length : common.length };
  }).sort((a, b) => b.score - a.score);
  return scores[0]?.score >= 2 && scores[0].score > (scores[1]?.score || 0) ? scores[0].message : undefined;
}
const portraitChatText = item => item.kind !== 'placeholder' && item.kind !== 'link' && Boolean(item.text?.trim()) &&
  !/通过了你的联系人验证请求|已添加你为联系人|已(?:经)?添加了.{0,30}现在(?:我们)?可以开始聊天/.test(item.text);

export function latestPortraitCustomerMessage(messages) {
  return messages.findLast(item => item.direction === 'incoming' && portraitChatText(item) &&
    !/^(?:你好|您好|好的?|嗯嗯?|收到|谢谢|了解|可以|明白了|行|没问题)[\s，。！？、,.!?~～]*$/.test(item.text.trim()));
}

export const workspaceTabs = manager => [
  ['portrait', '画像'], ['followup', '跟进'], ['reply', '回复'], ['detail', '资料'],
  ...(manager ? [['review', '复盘']] : []),
];

const nativeMarkup = manager => '<p id="notice" class="notice" role="status" hidden></p>' +
  '<nav class="compact-nav" aria-label="工作区"><button type="button" data-pane="conversation" aria-pressed="true">' + icon('message') + '聊天</button><button type="button" data-pane="assistant" aria-pressed="false">' + icon('sparkle') + '分析</button></nav>' +
  '<div class="desk-grid" data-pane="conversation"><section id="conversation" class="conversation-pane" aria-label="聊天与跟进"></section>' +
  '<aside class="assistant-pane" aria-label="聊单分析"><div class="assistant-tabs" id="assistant-tabs" role="tablist" aria-label="聊单工具">' +
  workspaceTabs(manager).map(([id, label]) =>
    '<button type="button" role="tab" id="tab-' + id + '" data-tab="' + id + '" aria-controls="analysis">' + icon(id) + label +
      '<span class="tab-dot" aria-hidden="true"></span></button>'
  ).join('') + '</div><div id="analysis" class="assistant-content" role="tabpanel" tabindex="0"></div></aside></div>' +
  '<dialog id="dialog"><div id="dialog-content"></div></dialog>';

export function mountChatWorkspace(root, { actor = 'manager', leadId = '', embedded = false, initialTab,
  chatEndpoint = '/api/sales/chat-workspace', customer, onOpenDetail, onOpenPhone, onSession, generateOnOpen = false,
  assistantOnly = false, onEvidence, initialMessage, phoneUnavailable, collector, autoRefresh = false } = {}) {
  const lifecycle = new AbortController();
  const document = root.ownerDocument;
  const prefix = embedded ? 'sales-chat-' + (document[workspaceInstance] = (document[workspaceInstance] ?? 0) + 1) + '-' : '';
  const scopedId = id => prefix + id;
  const scopedMarkup = html => prefix ? html.replace(/\s(id|for|aria-controls)="([\w-]+)"/g,
    (_, attribute, id) => ' ' + attribute + '="' + scopedId(id) + '"') : html;
  const byId = id => root.querySelector('#' + scopedId(id));
  if (embedded) {
    root.classList.add('sales-chat', 'sales-chat-embedded');
    root.innerHTML = scopedMarkup(nativeMarkup(actor === 'manager'));
    root.classList.toggle('sales-chat-assistant-only', assistantOnly);
  }
  const state = {
    actor,
    leadId,
    data: null,
    filter: 'all',
    query: '',
    tab: initialTab || (embedded ? 'portrait' : 'reply'),
    selectedMessage: initialMessage || '',
    selectedAnalysis: new Map(),
    drafts: draftCache,
    busy: '',
    syncing: false,
    followup: null,
    followupError: '',
    followupFeedback: null,
    recordings: [],
  };
  let followupRequest = 0;
  let followupPoll;
  let timelineRefreshTimer;
  let copiedTimer;
  const grid = root.querySelector('.desk-grid');
  const dialog = byId('dialog');
  const roleSelect = byId('role');
  const active = () => state.data?.active;
  const analysisFor = kind => {
    const list = active()?.[kind + 'History'] || [];
    return list.find(item => state.selectedAnalysis.get(state.leadId + ':' + kind) === item.id) || list[0];
  };
  const targetKey = result => active()?.draftScope && result?.id ? 'dsh-sales-reply-target:' + active().draftScope + ':' + result.id : '';
  function replyTarget(result) {
    const key = targetKey(result);
    if (!key) return result?.targetMessageId;
    try { return result.targetMessageId || localStorage.getItem(key) || replyTargets.get(key); }
    catch { return result.targetMessageId || replyTargets.get(key); }
  }

  const replyable = item => item?.direction === 'incoming' && item.kind !== 'placeholder' && Boolean(item.text?.trim());
  function defaultReplyTarget(lead, ...ids) {
    for (const id of ids) {
      const found = lead?.messages.find(item => item.id === id && replyable(item));
      if (found) return found;
    }
    return lead?.messages.findLast(replyable);
  }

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
    try { localStorage.setItem(key, field.value); } catch { return; }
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
      onSession?.(response);
      if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('工作台会话已过期，请重新打开页面');
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || '操作暂时不可用');
      return data;
    });
  }

  function applyData(data) {
    if (data.active?.id !== state.leadId) {
      followupRequest++;
      clearTimeout(followupPoll);
      state.followup = null;
      state.followupError = '';
      state.followupFeedback = null;
      state.recordings = [];
    }
    state.data = data;
    state.leadId = data.active?.id || '';
    if (!data.active?.messages.some(item => item.id === state.selectedMessage)) state.selectedMessage = '';
  }

  const recordingsEndpoint = chatEndpoint.endsWith('/chat') && chatEndpoint.replace(/chat$/, 'recordings');
  let recordingRequest = 0;
  async function refreshRecordings(id = state.leadId) {
    if (!recordingsEndpoint || !id || assistantOnly || lifecycle.signal.aborted) return;
    const request = ++recordingRequest;
    let recordings = [];
    try {
      const response = await fetch(recordingsEndpoint + '?' + new URLSearchParams({ customerId: id }), { signal: lifecycle.signal });
      onSession?.(response);
      if (response.ok) recordings = (await response.json()).recordings ?? [];
    } catch { /* A later workspace refresh can reload the timeline. */ }
    if (lifecycle.signal.aborted || request !== recordingRequest || state.leadId !== id ||
        JSON.stringify(state.recordings) === JSON.stringify(recordings)) return;
    const readinessChanged = state.recordings.some(row => row.state === 'ready') !== recordings.some(row => row.state === 'ready');
    state.recordings = recordings;
    paintConversation({ incremental: true });
    if (readinessChanged && state.tab === 'portrait' && !dialog.open) paintAssistant();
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
      void refreshRecordings();
      if (state.tab === 'followup') void readFollowup();
    }
  }

  async function refreshTimeline() {
    if (root.ownerDocument.hidden || lifecycle.signal.aborted) return;
    if (state.busy) {
      timelineRefreshTimer ??= setTimeout(() => {
        timelineRefreshTimer = undefined;
        void refreshTimeline();
      }, 250);
      return;
    }
    if (!active()) return;
    const previous = active();
    state.busy = 'refresh-timeline';
    try {
      const data = await api({ lead: previous.id });
      const next = data.active;
      if (!lifecycle.signal.aborted && next?.id === previous.id) {
        applyData(data);
        await refreshRecordings(previous.id);
        paintConversation({ incremental: true });
      }
    } catch {
      // A refresh can retry while the workbench or network is temporarily unavailable.
    } finally { state.busy = ''; }
  }

  function paintSyncButton() {
    const button = root.querySelector('[data-command="sync-wecom"]');
    if (button) {
      button.disabled = state.syncing;
      button.classList.toggle('is-busy', state.syncing);
      button.innerHTML = icon(state.syncing ? 'spinner' : 'refresh') + (state.syncing ? '同步中…' : '同步企微');
    }
  }

  async function syncWeCom(deviceId = '') {
    if (!collector || state.syncing || lifecycle.signal.aborted) return;
    state.syncing = true;
    paintSyncButton();
    notify('');
    try {
      if (!deviceId) {
        const { online, chosen } = await collector.choices(lifecycle.signal);
        if (lifecycle.signal.aborted) return;
        if (!online.length) throw new Error('暂无在线的采集助手。请在你的电脑上打开助手后重试。');
        if (!chosen) {
          showDialog('选择采集电脑', `<form class="case-fields" data-form="sync-wecom">
            <label>电脑<select name="device" required><option value="">请选择在线电脑</option>
              ${online.map(row => '<option value="' + escapeHtml(row.id) + '">' + escapeHtml(row.name +
                (row.lastReportAt ? ' · ' + time.format(new Date(row.lastReportAt)) : '')) + '</option>').join('')}
            </select></label><div class="actions"><button type="submit" class="button primary">开始同步</button></div></form>`);
          return;
        }
        deviceId = chosen.id;
      }
      const receipt = await collector.sync(deviceId, lifecycle.signal, message => notify(message));
      await refreshTimeline();
      notify(receipt);
    } catch (error) { notify(error.message, true); }
    finally { state.syncing = false; paintSyncButton(); }
  }

  async function action(command, fields = {}) {
    if (state.busy) return;
    rememberDraft();
    state.busy = command;
    if (command === 'reply' && fields.messageId) state.selectedMessage = fields.messageId;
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
      if (command === 'reply' && fields.messageId) {
        const key = targetKey(analysisFor('reply'));
        if (key) {
          replyTargets.set(key, fields.messageId);
          try { localStorage.setItem(key, fields.messageId); } catch { /* session cache remains available */ }
        }
      }
      if (!lifecycle.signal.aborted && dialog.open) dialog.close();
      if (command === 'case-draft') { state.tab = 'review'; notify('案例草稿已保存，审核后可发布。'); }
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

  function avatar(name) {
    return `<span aria-hidden="true" class="client-avatar" data-tone="${avatarTone(name)}">${escapeHtml(Array.from(name || '客')[0])}</span>`;
  }

  function paintClients() {
    if (!state.data || !byId('clients')) return;
    const query = state.query.trim().toLocaleLowerCase();
    const list = state.data.customers.filter(item =>
      (state.filter === 'all' || item.bound === (state.filter === 'connected')) &&
      (!query || [item.name, item.owner, item.source].some(value => String(value || '').toLocaleLowerCase().includes(query))));
    byId('client-count').textContent = list.length + ' 位';
    byId('clients').innerHTML = list.length ? list.map(item => `
      <button type="button" class="client-row" data-lead="${escapeHtml(item.id)}" aria-pressed="${item.id === state.leadId}" ${state.busy ? 'disabled' : ''}>
        ${avatar(item.name)}
        <span class="row-copy">
          <span class="row-title"><strong>${escapeHtml(item.name)}</strong><time datetime="${escapeHtml(item.lastAt)}">${escapeHtml(briefDate(item.lastAt))}</time></span>
          <span class="row-meta">${escapeHtml(item.owner)} · ${escapeHtml(item.bound ? item.stage : '待关联聊天')}</span>
        </span>
      </button>`).join('') : '<p class="empty">' + (query ? '没有符合搜索条件的客户。' : '此处暂无客户。') + '</p>';
  }

  function paintConversation({ incremental = false } = {}) {
    const node = byId('conversation');
    if (!active()) {
      node.innerHTML = '<p class="empty">' + (state.data ? '请选择一位客户。' : '正在载入聊天与跟进…') + '</p>';
      return;
    }
    const lead = active();
    const scrollNode = byId('timeline');
    const prior = scrollNode?.dataset.lead === lead.id ? scrollNode.scrollTop : null;
    const cited = new Set(analysisFor('portrait')?.evidence || []);
    const rows = [...lead.messages.map(item => ({ message: item, at: item.at })),
      ...lead.followups.map(item => ({ followup: item, at: item.at })),
      ...state.recordings.map(item => ({ recording: item, at: item.occurredAt }))].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    let lastDay = '';
    const currentDate = today();
    const thread = rows.map(row => {
      const date = fmt(day, row.at);
      const clock = fmt(time, row.at);
      const divider = date && date !== lastDay ? `<div class="day-divider">${date === currentDate ? '今天 · ' : ''}${escapeHtml(fmt(chatDay, row.at))}</div>` : '';
      lastDay = date;
      if (row.recording) {
        const recording = row.recording;
        const label = { queued: '排队中', running: '转写中', ready: '已转写', failed: '转写失败', revoked: '已撤销' }[recording.state];
        const evidence = [...cited].some(id => id.startsWith('recording:' + recording.id + ':'));
        const tone = { queued: 'gray', running: 'blue', ready: 'green', failed: 'red', revoked: 'gray' }[recording.state] || 'gray';
        return divider + `<article class="follow-note follow-recording" data-state="${escapeHtml(recording.state)}">
          <header class="follow-note-head"><span class="follow-note-icon" aria-hidden="true">${icon('mic')}</span>
            <h3>电话录音 · ${escapeHtml(clock)}</h3><span class="note-pill" data-tone="${tone}">${tone === 'blue' ? icon('spinner', 11) : ''}${escapeHtml(label)}</span></header>
          ${recording.preview ? '<p>' + escapeHtml(recording.preview) + '</p>' : ''}
          ${evidence || onOpenPhone ? '<div class="follow-note-foot">' + (evidence ? '<span class="portrait-citation">' + icon('sparkle', 11) + '画像依据</span>' : '') +
            (onOpenPhone ? '<button type="button" class="button plain" data-command="phone">' + icon('mic', 13) + '查看电话录音</button>' : '') + '</div>' : ''}</article>`;
      }
      if (row.followup) return divider + `<article class="follow-note follow-manual">
        <header class="follow-note-head"><span class="follow-note-icon" aria-hidden="true">${icon('note')}</span><h3>跟进记录 · ${escapeHtml(row.followup.author)} · ${clock}</h3></header>
        <p>${escapeHtml(row.followup.text)}</p>
        ${row.followup.nextAt ? '<span class="note-pill" data-tone="orange">' + icon('calendar', 11) + '下次跟进 ' + escapeHtml(row.followup.nextAt) + '</span>' : ''}</article>`;
      const msg = row.message;
      const outgoing = msg.direction === 'outgoing';
      return divider + `<div class="conversation-turn ${outgoing ? 'outgoing' : 'incoming'}">
        <button type="button" class="message${msg.kind === 'placeholder' ? ' message-placeholder' : ''}" data-message="${escapeHtml(msg.id)}" aria-pressed="${msg.id === state.selectedMessage}" aria-label="${outgoing ? '销售' : '客户'} ${escapeHtml(clock + ' ' + (msg.text || msg.type || '非文字消息'))}">${escapeHtml(msg.text || '【' + (msg.type || '非文字消息') + '】')}</button>
        <div class="message-meta"><time datetime="${escapeHtml(msg.at)}">${escapeHtml(clock)}</time>${cited.has(msg.id) ? '<span class="portrait-citation">' + icon('sparkle', 11) + '画像依据</span>' : ''}</div>
      </div>`;
    }).join('');
    const card = lead.id === leadId ? customer?.() : null;
    const grade = card?.effectiveGrade ?? card?.grade ?? lead.customerContext?.grade;
    const first = card?.firstResponse;
    const firstLabel = first?.state === 'replied' ? '首响 ' + first.minutes + ' 分钟'
      : first?.state === 'waiting' ? '待首响' : first?.state === 'unknown' ? '首响待核对' : '';
    const last = fmt(time, lead.lastAt);
    const syncedAt = lead.syncedAt ?? card?.chatFacts?.syncedAt;
    const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(syncedAt)) / 60000));
    const syncLabel = lead.bound ? '聊天已同步' + (Number.isFinite(elapsed) ? '（' + elapsed + ' 分钟前）'
      : last ? '（最近消息 ' + fmt(chartDay, lead.lastAt) + ' ' + last + '）' : '') : '待关联企微会话';
    const markup = scopedMarkup(`
      <header class="conversation-head">
        <div class="conversation-person">
          ${avatar(lead.name)}
          <div><div class="conversation-title"><h2>${escapeHtml(lead.name)}</h2>${/^[SABC]$/.test(grade) ? '<span class="grade-badge" data-grade="' + escapeHtml(grade) + '">' + escapeHtml(grade) + ' 级</span>' : ''}</div>
          <p class="conversation-meta">${escapeHtml([lead.source || '企微', firstLabel, syncLabel].filter(Boolean).join(' · '))}</p></div>
        </div>
        <div class="head-actions">
          ${collector ? '<button type="button" class="button secondary' + (state.syncing ? ' is-busy' : '') + '" data-command="sync-wecom" title="后台会自动同步，点这里立即同步"' +
            (state.syncing ? ' disabled>' + icon('spinner') + '同步中…</button>' : '>' + icon('refresh') + '同步企微</button>') : ''}
          ${onOpenPhone ? '<button type="button" class="button secondary" data-command="phone">' + icon('mic') +
            (phoneUnavailable ? '查看电话录音' : '导入电话录音') + '</button>' : ''}
          ${onOpenDetail ? '<button type="button" class="button secondary" data-command="detail">' + icon('detail') + '资料</button>' : ''}
          ${state.actor === 'manager' && !lead.bound ? '<button type="button" class="button secondary" data-command="bind">' + icon('link') + '关联会话</button>' : ''}
        </div>
      </header>
      <div id="timeline" class="timeline" data-lead="${escapeHtml(lead.id)}" aria-label="消息时间线">
        ${lead.count > lead.messages.length ? '<p class="day-divider">显示最近 ' + lead.messages.length + ' 条消息</p>' : ''}
        ${thread || '<p class="empty">暂无聊天。请等待企微归档采集及会话关联。</p>'}
      </div>
      <div class="conversation-foot">
        <p id="selection-label"></p>
        <p>聊天只读 · 请在企业微信里回复</p>
        <div class="actions">
          <button type="button" class="button plain" id="clear-focus" data-command="clear" hidden>清除</button>
          ${embedded ? '<button type="button" class="button plain" data-command="refresh">刷新</button>' : ''}
          ${state.actor === 'manager' && lead.bound ? '<button type="button" class="button plain" data-command="bind">调整关联</button>' : ''}
          <button type="button" class="button secondary analysis-mobile-entry" data-command="to-analysis">看分析</button>
        </div>
      </div>`);
    if (incremental && scrollNode) {
      const template = root.ownerDocument.createElement('template');
      template.innerHTML = markup;
      const refreshed = template.content.querySelector('#' + scopedId('timeline'));
      const header = node.querySelector('.conversation-head');
      const newHeader = template.content.querySelector('.conversation-head');
      if (header.innerHTML !== newHeader.innerHTML) header.replaceWith(newHeader);
      if (scrollNode.innerHTML !== refreshed.innerHTML) scrollNode.replaceChildren(...refreshed.childNodes);
    } else {
      node.innerHTML = markup;
    }
    const timeline = byId('timeline');
    timeline.scrollTop = prior ?? (rows.length > 12 ? timeline.scrollHeight : 0);
    paintSelection();
  }

  function paintSelection() {
    const msg = active()?.messages.find(item => item.id === state.selectedMessage);
    const label = byId('selection-label');
    if (label) label.textContent = msg
      ? '已选中 ' + fmt(time, msg.at) + ' 这条消息'
      : active()?.bound ? '点一条客户消息，生成针对这句话的回复' : '关联后的聊天会显示在这里。';
    if (byId('clear-focus')) byId('clear-focus').hidden = !msg;
    byId('conversation').querySelectorAll('[data-message]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.message === state.selectedMessage));
    });
  }

  function focusEvidence(id) {
    state.selectedMessage = id;
    mobilePane('conversation');
    paintSelection();
    const msg = byId('timeline')?.querySelector('[data-message="' + CSS.escape(id) + '"]');
    msg?.scrollIntoView({ block: 'nearest' });
    msg?.focus({ preventScroll: true });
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
    return '<section class="reply-references" aria-label="飞书资料引用"><h4>' + icon('book') + '参考资料' +
      (read ? '<small>已核对 ' + read + ' 篇</small>' : '') + '</h4>' +
      (status ? '<p class="reference-note" data-tone="' + (read < 2 ? 'orange' : 'gray') + '">' + icon(read < 2 ? 'alert' : 'info', 13) + status + '</p>' : '') +
      '<div class="evidence-list">' + items.filter(item => URL.parse(item.url || '')?.protocol === 'https:').map(item => '<a class="evidence-button reference-link" href="' + escapeHtml(item.url) +
        '" target="_blank" rel="noreferrer" title="' + escapeHtml(item.excerpt) + '">' + icon('file', 12) +
        escapeHtml([item.title, item.section].filter(Boolean).join(' · ')) + icon('external', 11) + '</a>').join('') + '</div>' +
      fold('查看资料摘录', items.filter(item => item.excerpt).map(item =>
        block(escapeHtml(item.title), item.excerpt)).join('')) + '</section>';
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
    const history = historySelector(lead[kind + 'History'] || [], result);
    const canGenerate = lead.messages.some(item => item.text) || (replyMode && lead.followups.length);
    const generate = `<button type="button" class="button ${result ? 'secondary' : 'primary'}${state.busy === kind ? ' is-busy' : ''}" data-command="${kind}" ${!canGenerate || state.busy ? 'disabled' : ''}>${icon(state.busy === kind ? 'spinner' : result ? 'refresh' : 'sparkle')}${state.busy === kind ? '分析中…' : result ? '重新生成' : replyMode ? '生成回复' : '生成复盘'}</button>`;
    const stale = result?.stale ? '<p class="stale-note">' + icon('alert', 13) + '依据有更新，请重新生成。</p>' : '';
    if (replyMode) {
      const target = result && state.busy !== 'reply'
        ? lead.messages.find(item => item.id === replyTarget(result) && replyable(item))
        : defaultReplyTarget(lead, state.selectedMessage);
      const quote = target ? `<div class="analysis-block reply-target"><header class="reply-target-head"><small>${icon('quote', 13)}回复这一句 · ${escapeHtml(fmt(chartDay, target.at) + ' ' + fmt(time, target.at))}</small>
        <button type="button" class="evidence-locate" data-evidence="${escapeHtml(target.id)}" title="在聊天中定位这条消息">${icon('locate', 12)}定位</button></header>
        <p>“${escapeHtml(target.text)}”</p></div>` : '';
      const draft = result ? savedDraft(result) : '';
      return quote + history + stale + (result ? `<div class="draft-area"><div class="draft-head"><label for="draft-text">${icon('sparkle')}回复草稿</label>
        <small class="draft-saved">${icon('checkCircle', 12)}已自动保存</small></div><textarea id="draft-text" rows="6">${escapeHtml(draft)}</textarea>
        <small class="draft-count" id="draft-count">${Array.from(String(draft ?? '').trim()).length} 字</small>
        <div class="actions"><button type="button" class="button primary" data-command="copy">${icon('copy')}复制，去企微发送</button>${generate}</div>
        </div><div class="analysis-block reply-why"><h3>${icon('bulb')}为什么这样写</h3><ul class="why-list">${[result.summary, result.approach].filter(Boolean).map(line => '<li>' + escapeHtml(line) + '</li>').join('')}</ul>
        ${feishuReferences(result)}</div>` : `<div class="analysis-placeholder"><p>${canGenerate ? '根据聊天和跟进生成一段可编辑的回复。' : '关联聊天或记录跟进后即可生成。'}</p><div class="actions">${generate}</div></div>`)
        + (assistantOnly ? '<p class="reply-hint">' + icon('info', 13) + '草稿改过的内容会自动保存。</p>' : '<p class="reply-hint">' + icon('info', 13) + '点中间任意一条客户消息，就会针对它生成回复。草稿改过的内容会自动保存。</p>')
        + (result ? getEvidence(result) : '') + fold('参考案例', caseReferences(result?.references || lead.matchedCases || []))
        + (state.actor !== 'manager' ? fold('案例库', renderCases()) : '');
    }
    if (!result) return `<div class="analysis-placeholder"><h3>${icon('review')}这段沟通的复盘</h3><p>${canGenerate ? '从对话里找出有效做法和改进建议。' : '关联聊天后即可分析。'}</p><div class="actions">${generate}</div></div>`;
    return history + stale + `<section class="analysis-block review-summary">
      <header><h3>${icon('review')}这段沟通的复盘</h3><small>只有主管能看</small></header>
      ${[['做得好', result.strength, 'green', 'checkCircle'], ['可以更好', result.gap, 'orange', 'alert'], ['建议', result.approach, 'blue', 'bulb']].map(([label, value, tone, glyph], index) =>
        value ? '<div class="review-part" data-review-part="' + index + '" data-tone="' + tone + '"><small>' + icon(glyph, 12) + label + '</small><p>' + escapeHtml(value) + '</p></div>' : '').join('')}
      <button class="button primary" type="button" data-command="case-form" ${state.busy ? 'disabled' : ''}>${icon('star')}存为案例草稿</button>
      </section>` + fold('复盘详情', block('沟通局面', result.summary) + block('示范回复', result.draft) + getEvidence(result)
        + `<div class="actions">${generate}</div>`);
  }

  function fold(label, content) {
    return content ? `<details class="workspace-fold"><summary>${label}</summary><div class="fold-body">${content}</div></details>` : '';
  }

  const purchaseScopes = { stopped: '停止联系', closed: '不适配／已关闭', won: '已成交 · 履约中', paused: '暂停跟进', open: '按客户意愿跟进' };
  const purchaseStates = { review: '待复核', failed: '分析失败', undecided: '待判断', choose: '请选择当前购买事项' };
  const purchaseSource = { manual: '人工确认', adopted: '人工采用建议', system: '系统采用' };
  function renderPurchaseRating(rating) {
    if (!rating) return '';
    const legacy = rating.legacy ? '<p>' + escapeHtml(rating.legacy.grade === 'D' ? '历史 D · 状态待核' :
      rating.legacy.cleared ? '历史人工清空 · 适用事项待核' :
        '历史 ' + (rating.legacy.grade || '评级') + ' · 适用事项待核') +
      escapeHtml(rating.legacy.reason ? ' · ' + rating.legacy.reason : '') + '</p>' : '';
    const edit = true;
    const actionIcons = { select: 'target', adopt: 'check', manual: 'pencil', fact: 'note', restore: 'refresh' };
    const itemButton = (item, action, label, primary = false) => '<button type="button" class="button ' + (primary ? 'primary' : 'secondary compact') +
      '" data-command="purchase" data-purchase="' + escapeHtml(item.id) + '" data-purchase-action="' + action + '"' +
      (state.busy ? ' disabled' : '') + '>' + icon(actionIcons[action], 13) + label + '</button>';
    const chips = (values, kind) => values.length ? values.map(value => '<span class="condition-chip" data-kind="' + kind + '">' +
      icon(kind === 'ok' ? 'check' : 'circle', 11) + escapeHtml(value) + '</span>').join('') :
      '<span class="condition-chip is-placeholder">暂无</span>';
    const metaChip = (tone, glyph, text) => '<span class="meta-chip" data-tone="' + tone + '">' + icon(glyph, 12) + escapeHtml(text) + '</span>';
    const scopeTones = { stopped: 'red', closed: 'gray', won: 'green', paused: 'orange', open: 'blue' };
    const quoteTones = { unknown: 'orange', valid: 'green', expired: 'red', withdrawn: 'gray', accepted: 'green' };
    const ordered = rating.active ? [rating.active, ...rating.items.filter(item => item.id !== rating.active.id)] : rating.items;
    const proofRows = item => item.candidate.evidence.map(proof => '<li><p>' + escapeHtml(proof.quote) + '</p><small>' +
      escapeHtml([proof.evidence?.from, fmt(chartDate, proof.evidence?.at), fmt(time, proof.evidence?.at), proof.evidence?.recorder].filter(Boolean).join(' · ')) +
      '</small>' + (proof.evidence?.id && active().messages.some(message => message.id === proof.evidence.id) ?
        '<button type="button" class="inline-evidence" data-evidence="' + escapeHtml(proof.evidence.id) + '">查看原话</button>' : '') +
      (proof.question ? '<p>关联提问 · ' + escapeHtml(proof.question.text) + '</p>' : '') + '</li>').join('');
    const compactItems = ordered.map(item => {
      const candidate = item.candidate, current = item.effective;
      const official = current?.cleared ? '已人工清空' : current?.grade ? current.grade + ' 类 · ' + purchaseSource[current.source] : '尚无生效等级';
      const advice = candidate.status === 'ready' ? '建议 ' + candidate.grade + ' 类' +
        (current?.grade === candidate.grade && !item.review ? '' : ' · 待采用') :
        (purchaseStates[candidate.status] || '待判断') + (candidate.grade ? ' · 最近证据支持 ' + candidate.grade + ' 类' : '');
      const isActive = rating.active?.id === item.id;
      const shownGrade = current?.cleared ? '' : current?.grade || '';
      const title = '<header class="purchase-head"><span class="grade-badge grade-badge-lg" data-grade="' + escapeHtml(shownGrade) + '" title="' +
        escapeHtml(shownGrade ? '当前生效 ' + shownGrade + ' 类' : '尚无生效等级') + '">' + escapeHtml(shownGrade || '—') + '</span>' +
        '<h4>' + escapeHtml(item.name) + '</h4>' + (isActive ? '<span class="soft-pill" data-tone="blue">当前事项</span>' : '') + '</header>';
      const gate = purchaseScopes[item.restriction.status] + (item.restriction.channel ? ' · ' + item.restriction.channel.quote : '') +
        (candidate.grade === 'C' ? ' · 复联许可 ' + item.restriction.recontact : '');
      const quoteState = { unknown: '有效期待核', valid: '有效', expired: '已过期', withdrawn: '已撤回', accepted: '已接受' }[item.quoteState];
      const expiry = item.quotation?.validUntil ? ' · 有效至 ' + item.quotation.validUntil : '';
      const offer = item.quotation ? '<p>报价依据 · ' + escapeHtml(item.quotation.quote) +
        ' · ' + escapeHtml((quoteState || (item.quotation.usable ? '有效' : '有效期待核')) + expiry) + '</p>' : '';
      const meta = '<div class="purchase-meta">' + metaChip(scopeTones[item.restriction.status] || 'gray',
        item.restriction.status === 'stopped' ? 'ban' : 'message', gate) +
        (item.quotation || quoteState ? metaChip(quoteTones[item.quoteState] || (item.quotation?.usable ? 'green' : 'orange'), 'receipt',
          '报价 · ' + (quoteState || (item.quotation.usable ? '有效' : '有效期待核')) + expiry) : '') +
        (item.payment.status !== 'unknown' ? metaChip(item.payment.status === 'paid' ? 'green' : 'blue', 'wallet',
          '付款 · ' + (item.payment.status === 'paid' ? '已有收款核验' : '已表达付款安排')) : '') + '</div>';
      const conditions = '<div class="purchase-conditions"><div class="condition-row"><small>已确认</small><div>' +
        chips(candidate.satisfied.map(row => row.label), 'ok') + '</div></div><div class="condition-row"><small>关键缺项</small><div>' +
        chips(candidate.missing, 'missing') + '</div></div></div>';
      const details = offer + (item.plan ? '<p>方案依据 · ' + escapeHtml(item.plan.quote) + '</p>' : '') +
        '<ul class="portrait-list">' + proofRows(item) + '</ul>';
      const actions = edit ? '<div class="actions purchase-actions">' +
        (candidate.status === 'ready' ? itemButton(item, 'adopt', '采用建议', true) : '') +
        (!isActive ? itemButton(item, 'select', '设为当前事项') : '') +
        itemButton(item, 'manual', '人工改判') + itemButton(item, 'fact', '修正事项资料') +
        (item.locked ? itemButton(item, 'restore', '恢复自动评级') : '') + '</div>' : '';
      const history = item.history.length ? fold('评级历史', item.history.map(row => '<p>' +
        escapeHtml([fmt(chartDate, row.at), purchaseSource[row.mode] || ({ adopt: '人工采用建议', clear: '人工清空', restore: '恢复自动' })[row.mode],
          row.grade, row.reason].filter(Boolean).join(' · ')) + '</p>').join('')) : '';
      const adviceState = candidate.status === 'ready' ? (current?.grade === candidate.grade && !item.review ? 'agreed' : 'pending') : candidate.status;
      return '<article class="purchase-item" data-grade="' + escapeHtml(shownGrade) + '"' + (isActive ? ' data-active="true"' : '') + '>' + title +
        '<div class="purchase-status"><p class="purchase-effective"><strong>当前生效 · ' + escapeHtml(official) + '</strong></p>' +
        '<p class="purchase-ai" data-state="' + escapeHtml(adviceState) + '">' + icon('sparkle', 12) + 'AI · ' + escapeHtml(advice) + '</p></div>' +
        (item.review && item.previousGrade ? '<p class="stale-note">' + icon('alert', 13) + '上次评级 ' +
          escapeHtml(item.previousGrade) + ' · 待复核</p>' : '') + '<p class="purchase-reason">' + escapeHtml(candidate.reason) +
        '</p><small class="purchase-quality">证据质量 · ' + escapeHtml(candidate.quality) + '</small>' + conditions + meta +
        '<p class="purchase-next">' + icon('arrow', 13) + '下一步 · ' + escapeHtml(candidate.nextAction) + '</p>' +
        '<p class="purchase-budget">' + icon('wallet', 13) + '预算 · ' + escapeHtml(factValue(item.fields.budget)) + '</p>' +
        actions + fold('查看条件和聊天依据', details) + history + '</article>';
    });
    return '<section class="analysis-block purchase-rating" aria-label="购买事项评级"><header class="block-head"><h3>' + icon('target') + '购买事项评级</h3>' +
      (rating.at ? '<small>评估于 ' + escapeHtml(fmt(chartDate, rating.at) + ' ' + fmt(time, rating.at) +
        ' · ' + rating.rulesVersion) + '</small>' : '') + '</header>' +
      (rating.globalStop ? '<p class="stale-note purchase-stop">' + icon('ban', 13) + '停止主动联系</p>' : '') + legacy +
      (compactItems.join('') || '<p class="is-placeholder">' + escapeHtml(purchaseStates[rating.status] || '待判断') + ' · 产品方向待确认</p>') +
      '</section>';
  }

  async function updatePurchase(command, fields = {}) {
    if (state.busy) return;
    state.busy = command;
    const dailyEndpoint = chatEndpoint.endsWith('/chat') ? chatEndpoint.replace(/chat$/, 'daily') : '/api/sales/daily';
    try {
      const response = await fetch(dailyEndpoint, {
        signal: lifecycle.signal, method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action: command, id: state.leadId, ...fields }),
      });
      onSession?.(response);
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || '购买事项操作未完成');
      if (active()) active().purchaseRating = result;
      if (dialog.open) dialog.close();
      notify('已保存购买事项。');
    } catch (error) { notify(error.message, true); }
    finally { state.busy = ''; paint(); }
  }

  function purchaseCommand(data) {
    const item = active()?.purchaseRating?.items.find(row => row.id === data.purchase);
    if (!item) return;
    const action = data.purchaseAction;
    const fields = { purchaseId: item.id, version: item.version };
    if (action === 'select') return void updatePurchase('purchase-select', fields);
    if (action === 'adopt' || action === 'restore') return void updatePurchase('purchase-decision', { ...fields, mode: action });
    const hidden = Object.entries(fields).map(([key, value]) => '<input type="hidden" name="' + key + '" value="' + escapeHtml(value) + '">').join('');
    const form = (action === 'manual' ?
      '<label>生效等级<select name="grade"><option value="">清空评级</option><option>S</option><option>A</option><option>B</option><option>C</option></select></label>' +
      '<label>分级理由<input name="reason" maxlength="200"></label>' :
      '<label>需要修正的资料<select name="field"><option value="budget">预算</option><option value="needs">需求</option><option value="decision">决策关系</option></select></label>' +
      '<label>修正值（留空即人工清空）<input name="value" maxlength="800"></label><label><input name="restore" type="checkbox">恢复自动值</label>');
    showDialog(item.name, '<form class="case-fields" data-form="' + (action === 'manual' ? 'purchase-decision' : 'purchase-fact') +
      '">' + hidden + form + '<button type="submit" class="button primary">保存</button></form>');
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
    const canGenerate = lead.messages.some(portraitChatText) || lead.followups.length || state.recordings.some(row => row.state === 'ready');
    const button = '<button type="button" class="button secondary portrait-update' + (state.busy === 'portrait' ? ' is-busy' : '') + '" data-command="portrait"' +
      (state.busy || !canGenerate ? ' disabled' : '') + '>' + icon(state.busy === 'portrait' ? 'spinner' : result && !result.legacy ? 'refresh' : 'sparkle') +
      (state.busy === 'portrait' ? '分析中…' : result && !result.legacy ? '更新画像' : '生成画像') + '</button>';
    const statistics = fold('聊天统计', conversationCharts(lead.messages));
    const ratingCard = renderPurchaseRating(lead.purchaseRating);
    const historyState = lead.dossier?.history;
    const historyTone = { complete: 'green', failed: 'red', organizing: 'blue' }[historyState?.state] || 'orange';
    const historyLabel = historyState?.total ? '<p class="stale-note history-note" data-tone="' + historyTone + '">' + icon(historyTone === 'green' ? 'checkCircle' : historyTone === 'blue' ? 'spinner' : 'alert', 13) +
      escapeHtml(({ pending: '历史资料待继续整理', organizing: '正在整理历史资料', complete: '历史资料整理完成',
        failed: '历史资料部分失败，可在客户档案中重试', unavailable: '历史资料等待配置分析模型' })[historyState.state] +
        ' · ' + historyState.done + ' / ' + historyState.total + ' 条') + '</p>' : '';
    if (!result?.portrait) return ratingCard + '<p class="analysis-placeholder">' + (canGenerate
      ? '用聊天、跟进和电话转写生成画像。' : '请先同步聊天、记录跟进或导入电话录音。') + '</p>' + historyLabel + button + statistics;
    const profile = result.portrait;
    const fields = lead.dossier?.fields || lead.customerContext?.dossier;
    const scoped = lead.purchaseRating?.items.length ? lead.purchaseRating.active?.fields || {} : fields;
    const portraitFact = (item, fallback) => item?.state === 'cleared' || item?.value || item?.withdrawn || item?.candidates?.length
      ? factValue(item) : fallback;
    const business = fields?.business?.state === 'cleared' ? '已人工清空' : fields?.business?.value;
    const facts = [...(business ? [['客户业务', business]] : []),
      ...(lead.purchaseRating ? [] : [['意向', profile.intent]]), ['紧迫度', profile.urgency],
      ['预算', portraitFact(scoped?.budget, fields ? '未提及' : profile.budget)],
      ['决策人', portraitFact(scoped?.decision, fields ? '未明确' : profile.decisionMaker)]];
    const currentItems = (item, fallback) => !fields ? fallback : item?.items?.length ?
      item.items.map(fact => ({ text: fact.value, messageId: fact.evidenceId, excerpt: fact.excerpt, at: fact.at })) : item?.value ? [item.value] : [];
    const evidence = lead.messages.filter(message => (result.evidence || []).includes(message.id));
    const latestCustomer = latestPortraitCustomerMessage(lead.messages);
    const latestText = latestCustomer?.text.trim() || '';
    const latestRemark = latestCustomer ? '<div class="portrait-latest"><h3>' + icon('quote', 13) + '最近客户原话</h3><p>“' +
      escapeHtml(latestText.slice(0, 150) + (latestText.length > 150 ? '…' : '')) +
      '”</p><button class="inline-evidence evidence-chip" type="button" data-evidence="' + escapeHtml(latestCustomer.id) + '">' + icon('clock', 11) +
      escapeHtml(fmt(chartDate, latestCustomer.at) + ' ' + fmt(time, latestCustomer.at)) + ' · 查看消息</button></div>' : '';
    const listKinds = { 咨询重点: ['inquiry', 'locate'], 需求: ['needs', 'checkCircle'], 顾虑: ['concerns', 'alert'], 下一步: ['next', 'arrow'],
      历史下一步建议: ['next', 'arrow'], 话术参考: ['talk', 'message'], 风险: ['risk', 'alert'] };
    const list = (label, items = []) => {
      const rows = items.filter(Boolean);
      const [kind, glyph] = listKinds[label] || ['other', 'circle'];
      return rows.length ? '<div class="analysis-block portrait-group" data-kind="' + kind + '"><h3><span class="group-icon" aria-hidden="true">' + icon(glyph, 13) +
        '</span>' + label + '<small class="group-count">' + rows.length + '</small></h3><ul class="portrait-list">' +
        rows.map(item => {
          const value = typeof item === 'string' ? item : item.text;
          const message = item.messageId ? lead.messages.find(message => message.id === item.messageId) : portraitEvidence(value, evidence, item.messageId);
          return '<li><span class="portrait-item-text">' + escapeHtml(value) + '</span>' + (message
            ? ' <button class="inline-evidence evidence-chip" type="button" data-evidence="' + escapeHtml(message.id) +
              '" aria-label="跳到画像依据 ' + escapeHtml(fmt(time, message.at)) + '">' + icon('clock', 11) + escapeHtml(fmt(time, message.at)) + '</button>'
            : '') + (item.excerpt ? '<details><summary>客户原话 · ' + escapeHtml(fmt(chartDate, item.at)) + '</summary><p>' +
              escapeHtml(item.excerpt) + '</p></details>' : '') + '</li>';
        }).join('') + '</ul></div>' : '';
    };
    const status = result.legacy ? '<p class="stale-note">' + icon('alert', 13) + '旧版画像 · 待更新</p>' :
      result.stale ? '<p class="stale-note">' + icon('alert', 13) + '画像待更新 · 有新资料尚未分析</p>' : '';
    const factIcons = { 客户业务: 'building', 意向: 'flame', 紧迫度: 'zap', 预算: 'wallet', 决策人: 'decision' };
    const signalLevel = value => {
      const text = String(value ?? '').trim();
      if (placeholderValue(text) || /未知|不明|未提及|待确认/.test(text)) return 0;
      if (/低|弱|不急|观望|暂缓|冷/.test(text)) return 1;
      if (/高|强|急|紧|马上|立即|尽快|热/.test(text)) return 3;
      return 2;
    };
    const factCell = ([label, value]) => {
      const shown = value || '待确认';
      const scaled = label === '意向' || label === '紧迫度';
      const level = scaled ? signalLevel(shown) : 0;
      return '<div class="portrait-fact" data-kind="' + (factIcons[label] || 'circle') + '"' + (scaled ? ' data-level="' + level + '"' : '') +
        '><dt>' + icon(factIcons[label] || 'circle', 13) + label + '</dt><dd' + (placeholderValue(shown) ? ' class="is-placeholder"' : '') + '>' +
        escapeHtml(shown) + '</dd>' + (scaled ? '<span class="signal-scale" aria-hidden="true"><i></i><i></i><i></i></span>' : '') + '</div>';
    };
    const tags = Array.isArray(profile.tags) ? profile.tags : result.tags || [];
    const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(result.at)) / 60000));
    const updated = Number.isFinite(elapsed) ? elapsed < 60 ? elapsed + ' 分钟前' : briefDate(result.at) : '';
    const covered = result.coverage ? '本轮分析 ' + result.coverage.count + ' 条 · ' + [result.coverage.firstAt, result.coverage.lastAt]
      .map(value => fmt(chartDate, value)).filter(Boolean).join(' 至 ') : '历史分析';
    return historySelector(history, result) + status + `<section class="analysis-block portrait-summary" aria-label="客户画像概况">
      <small class="portrait-meta">${icon('sparkle', 12)}${escapeHtml(covered)}${updated ? ' · 更新于 ' + escapeHtml(updated) : ''}</small>
      <p>${escapeHtml(result.summary)}</p><dl class="portrait-facts">${facts.map(factCell).join('')}</dl></section>`
      + latestRemark + list('咨询重点', currentItems(fields?.inquiry, []))
      + list('需求', currentItems(scoped?.needs, profile.needs)) + list('顾虑', currentItems(fields?.concerns, profile.objections))
      + ratingCard
      + (lead.purchaseRating ? '' : list(result.stale ? '历史下一步建议' : '下一步', [result.approach]))
      + (tags.length ? '<div class="portrait-tags">' + tags.map(tag => '<span>' + icon('tag', 11) + escapeHtml(tag) + '</span>').join('') + '</div>' : '')
      + button + historyLabel + getEvidence(result) + fold('更多画像内容', list('话术参考', result.talkingPoints) + list('风险', result.risks))
      + statistics + (result.approach && !result.stale ? '<button class="button plain" type="button" data-tab="reply">查看回复建议 ›</button>' : '');
  }

  function factValue(item) {
    if (item?.state === 'cleared') return '已人工清空';
    return item?.value || (item?.withdrawn ? '已撤回或未批准' : item?.candidates?.length ? '待核对' : '待补充');
  }

  function renderDetail() {
    const lead = active();
    if (!lead) return '<p class="empty">选择客户后可查看资料。</p>';
    const card = lead.id === leadId ? customer?.() : null;
    const first = card?.firstResponse;
    const context = lead.customerContext || {};
    const dossier = lead.dossier?.fields || context.dossier || {};
    const fields = lead.purchaseRating?.items.length ? { ...dossier, needs: lead.purchaseRating.active?.fields.needs,
      budget: lead.purchaseRating.active?.fields.budget } : dossier;
    const firstText = first?.state === 'replied' ? '用时 ' + first.minutes + ' 分钟' : first?.state === 'waiting' ? '待首响' : '待核对';
    const firstTone = first?.state === 'replied' ? 'green' : first?.state === 'waiting' ? 'orange' : '';
    const grade = lead.purchaseRating ? lead.purchaseRating.active?.effective?.grade : card?.effectiveGrade || card?.grade || context.grade;
    const gradeName = lead.purchaseRating ? lead.purchaseRating.active?.name : '';
    const gradeText = lead.purchaseRating ? [gradeName, grade || '待判断'].filter(Boolean).join(' · ') : grade;
    const gradeCell = /^[SABC]$/.test(grade || '') ? '<span class="grade-badge" data-grade="' + escapeHtml(grade) + '">' + escapeHtml(grade) + ' 级</span>' +
      (gradeName ? '<span class="settings-sub">' + escapeHtml(gradeName) + '</span>' : '') : '';
    const nextText = [card?.nextStep ?? context.plan?.nextStep, card?.nextAt ?? context.plan?.nextAt].filter(Boolean).join(' · ');
    const nextDate = String(card?.nextAt ?? context.plan?.nextAt ?? '').slice(0, 10);
    const todayKey = chartDate.format(new Date());
    const contact = factValue(fields.contact);
    const groups = [
      ['跟进与评级', [
        ['首响', firstText, 'zap', 'orange', firstTone ? '<span class="soft-pill" data-tone="' + firstTone + '">' + escapeHtml(firstText) + '</span>' : ''],
        ['客户等级', gradeText, 'review', 's', gradeCell],
        ['下一步', nextText, 'calendar', 'blue', nextText && /^\d{4}-\d{2}-\d{2}$/.test(nextDate) && nextDate <= todayKey
          ? '<span class="settings-due" data-tone="red">' + escapeHtml(nextText) + '</span>' : ''],
      ]],
      ['企业与背景', [
        ['公司／机构', factValue(fields.company), 'building', 'indigo'],
        ['机构规模', factValue(fields.scale), 'users', 'teal'],
        ['年流水', factValue(fields.annualRevenue), 'trend', 'green'],
      ]],
      ['需求与偏好', [
        ['核心需求', factValue(fields.needs), 'target', 'blue'],
        ['预算', factValue(fields.budget), 'wallet', 'orange'],
        ['联系方式', contact, 'message', 'green', placeholderValue(contact) ? '' : '<span class="settings-contact">' + escapeHtml(contact) + '</span>'],
      ]],
    ];
    return groups.map(([title, rows]) => '<section class="settings-group" aria-label="' + title + '"><h3 class="settings-group-title">' + title +
      '</h3><dl class="assistant-settings">' + rows.map(([label, value, glyph, tone, html]) => {
        const shown = value || '待补充';
        return '<div><dt><span class="row-icon" data-tone="' + tone + '" aria-hidden="true">' + icon(glyph, 13) + '</span>' + label + '</dt><dd' +
          (placeholderValue(shown) ? ' class="is-placeholder"' : '') + '>' + (html || escapeHtml(shown)) + '</dd></div>';
      }).join('') + '</dl></section>').join('')
      + (onOpenDetail ? '<button type="button" class="button secondary portrait-update" data-command="detail">' + icon('detail') + '查看全部资料</button>' : '');
  }

  function renderCases() {
    const cases = state.data?.cases || [];
    const captions = { published: '已发布', draft: '草稿', withdrawn: '已撤回' };
    return cases.length ? cases.map(item => {
      const command = item.status === 'published' ? 'case-withdraw' : 'case-publish';
      return `<article class="case-card" data-case="${escapeHtml(item.id)}" data-status="${escapeHtml(item.status)}" tabindex="-1">
        <div class="case-card-head"><h3>${icon('star', 13)}${escapeHtml(item.title)}</h3><span class="chip ${item.status === 'draft' ? 'warn' : item.status === 'published' ? 'success' : 'quiet'}">${captions[item.status] || '待审核'}</span></div>
        <p>${escapeHtml(item.status === 'published' ? '回复建议会自动参考' : item.status === 'draft' ? '待审核' : '已从回复参考中移除')}</p>
        ${item.tags?.length ? '<div class="case-tags">' + item.tags.map(tag => '<span>' + escapeHtml(tag) + '</span>').join('') + '</div>' : ''}
        <details><summary>查看案例</summary>
          <p><strong>${escapeHtml(item.outcome)}</strong> · ${escapeHtml(item.situation)}</p>
          <p><strong>处理</strong>　${escapeHtml(item.action)}</p>
          <p><strong>经验</strong>　${escapeHtml(item.lesson)}</p>
          ${state.actor === 'manager' ? `<div class="actions"><button type="button" class="button secondary" data-command="${command}" data-case-id="${escapeHtml(item.id)}" ${state.busy ? 'disabled' : ''}>${icon(item.status === 'published' ? 'ban' : 'upload', 13)}${item.status === 'published' ? '撤回' : '审核并发布'}</button></div>` : ''}
        </details></article>`;
    }).join('') : '<p class="empty">暂无可查看的团队案例。</p>';
  }

  const followupUrl = chatEndpoint.endsWith('/chat') ? chatEndpoint.replace(/chat$/, 'followup') : '/api/sales/followup';
  const followupLocationUrl = chatEndpoint.endsWith('/chat') ? chatEndpoint.replace(/chat$/, 'followup-location') : '';
  const followTime = at => at ? /^(?:\d{4}-\d{2}-\d{2})$/.test(at) ? at :
    [fmt(chartDate, at), fmt(time, at)].filter(Boolean).join(' ') || '时间待核' : '时间待核';
  const actionTypes = { appointment: '客户已约定', plan: '销售计划', internal: '内部安排' };
  const actionStates = { pending: '待执行', completed: '已完成', cancelled: '已取消' };
  const followStatus = { queued: '等待同步', creating: '新建文档待确认', 'writing-document': '正在更新正文',
    'waiting-target': '未配置飞书或当前只读', partial: '正文已确认，表格待更新',
    'needs-review': '发布需要核对', retry: '等待重试', synced: '上次版本已核对', superseded: '已有更新版本' };
  const followIcons = { 'follow-organize': 'sparkle', 'follow-cancel': 'spinner', 'follow-add': 'plus', 'follow-full': 'file',
    'follow-publish-test': 'upload', 'follow-retry': 'refresh', 'follow-refresh': 'refresh', 'follow-review': 'sparkle',
    'follow-correct': 'pencil', 'follow-action': 'checkCircle', 'follow-plan': 'plus', 'follow-next': 'arrow',
    'keep-feishu': 'file', 'overwrite-ai': 'sparkle' };
  const followButton = (command, caption, attrs = '', tone = 'secondary') => '<button type="button" class="button ' + tone + '" data-command="' +
    command + '" ' + attrs + '>' + (followIcons[command] ? icon(followIcons[command], 13) : '') + caption + '</button>';
  const channelKinds = { 企微: 'wecom', 微信: 'wecom', 电话: 'phone', 会议: 'meeting', 线下: 'offline' };
  const channelIcons = { wecom: 'message', phone: 'phone', meeting: 'video', offline: 'pin', event: 'layers', other: 'note' };
  async function followRequest(query = {}, body) {
    let response;
    const publication = ['retry-sync', 'keep-feishu', 'overwrite-ai'].includes(body?.action);
    try {
      response = await fetch(followupUrl + '?' + new URLSearchParams({ lead: state.leadId, ...query }), {
        signal: AbortSignal.any([lifecycle.signal, AbortSignal.timeout(body?.action === 'publish-test' ? 80000 : publication ? 55000 : 12000)]),
        ...(body && { method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ id: state.leadId, ...body }) }),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError') throw new Error('工作台响应超时。请刷新档案核对任务状态。');
      throw error;
    }
    onSession?.(response);
    const result = await response.json().catch(() => null);
    if (!response.ok || !result) throw Object.assign(new Error(result?.error || '跟进档案暂不可用'), { status: response.status });
    return result;
  }
  const shouldPollFollowup = task =>
    ['queued', 'running'].includes(task?.state) || (task?.state === 'saved' && task.startedAt && !task.finishedAt &&
      Date.now() - Date.parse(task.startedAt) < 120000);
  async function readFollowup() {
    if (!state.leadId || lifecycle.signal.aborted) return;
    const id = state.leadId;
    const request = ++followupRequest;
    clearTimeout(followupPoll);
    try {
      const next = await followRequest();
      if (id !== state.leadId || request !== followupRequest || lifecycle.signal.aborted) return;
      const changed = JSON.stringify(next) !== JSON.stringify(state.followup) || state.followupError;
      state.followup = next;
      state.followupError = '';
      if (changed && state.tab === 'followup' && !dialog.open) paintAssistant();
      if (state.tab === 'followup' && shouldPollFollowup(next.task)) {
        followupPoll = setTimeout(() => void readFollowup(), 2500);
      }
    } catch (error) {
      if (id !== state.leadId || request !== followupRequest || lifecycle.signal.aborted) return;
      state.followupError = error.message;
      if (state.tab === 'followup' && !dialog.open) paintAssistant();
      if (state.tab === 'followup' && shouldPollFollowup(state.followup?.task)) {
        followupPoll = setTimeout(() => void readFollowup(), 5000);
      }
    }
  }
  function memoRows(notes, canEdit, canReview = false) {
    const events = { handoff: '客户转交', grade: '评级变更', 'purchase-grade': '事项评级', 'queue-status': '客户状态', follow: '撤销跟进' };
    return notes.map(note => {
      if (note.type !== 'memo') return '<article class="memo-item" data-channel="event"><span class="memo-node" aria-hidden="true"></span>' +
        '<header class="memo-head"><time>' + escapeHtml(followTime(note.at)) + '</time><span class="channel-pill" data-channel="event">' +
        icon(channelIcons.event, 11) + escapeHtml(events[note.type] || '业务记录') + '</span></header><p>' + escapeHtml(note.text) + '</p></article>';
      const records = [note.customer, note.sales, note.results, note.blockers].flat();
      const detail = records.map(item => '<p>' + escapeHtml(item.from + ' · ' + item.text) +
        '</p><small>' + escapeHtml(followTime(item.at) + ' · ' + item.source) + '</small>' +
        (active()?.messages.some(message => message.id === item.originalId) ? '<button type="button" class="inline-evidence" data-evidence="' +
          escapeHtml(item.originalId) + '">查看原话</button>' : '')).join('');
      const summary = note.correction ? note.correction.text || '已人工清空' : note.summary || note.results[0]?.text || records[0]?.text || '暂无已核实结果';
      const [latestReview, ...olderReviews] = note.reviewHistory || [];
      const reviewLine = (tone, label, value) => '<div class="review-line" data-tone="' + tone + '"><strong>' + label + '</strong><p' +
        (placeholderValue(value) ? ' class="is-placeholder"' : '') + '>' + escapeHtml(value) + '</p></div>';
      const reviewRows = review => reviewLine('green', '做得好', review.effective || '待核对') +
        reviewLine('orange', '可改进', review.gap || '待核对') + (review.next ? reviewLine('blue', '下次建议', review.next) : '');
      const reviewSource = review => review.evidence.map(item => '<p>' + escapeHtml(followTime(item.at) + ' · ' + item.text) + '</p>' +
        (active()?.messages.some(message => message.id === item.originalId) ? '<button class="inline-evidence" type="button" data-evidence="' +
          escapeHtml(item.originalId) + '">查看原话</button>' : '')).join('');
      const reviews = latestReview ? '<section class="followup-review" aria-label="本次复盘"><header><h4>' + icon('star', 12) + '本次复盘</h4><small' +
        (latestReview.stale ? ' class="review-stale"' : '') + '>' +
        escapeHtml('Harness · ' + followTime(latestReview.at) + (latestReview.stale ? ' · 原资料有更新，待复盘' : '')) +
        '</small></header>' + reviewRows(latestReview) + fold('复盘依据', reviewSource(latestReview)) +
        fold('复盘历史', olderReviews.map(item => '<small>' + escapeHtml(followTime(item.at)) + '</small>' + reviewRows(item)).join('')) + '</section>' : '';
      const channel = channelKinds[note.channel] || 'other';
      return '<article class="memo-item" data-channel="' + channel + '"><span class="memo-node" aria-hidden="true"></span>' +
        '<header class="memo-head"><time>' + escapeHtml(followTime(note.at)) + '</time>' +
        (note.channel ? '<span class="channel-pill" data-channel="' + channel + '">' + icon(channelIcons[channel], 11) + escapeHtml(note.channel) + '</span>' : '') +
        '<small>' + escapeHtml([note.origin, ...note.actors].filter(Boolean).join(' · ')) + '</small></header>' +
        (note.title ? '<p class="memo-title"><strong>' + escapeHtml(note.title) + '</strong></p>' : '') +
        '<p class="memo-summary">' + escapeHtml(summary) + '</p>' +
        (note.recordedAt ? '<small class="memo-recorded">录入 ' + escapeHtml(followTime(note.recordedAt)) + '</small>' : '') +
        fold('来源与修订', detail + (note.correction?.history || []).map(item =>
          '<p>' + escapeHtml('旧修订 · ' + followTime(item.at) + ' · ' + (item.text || '已清空')) + '</p>').join('')) +
        reviews + '<div class="actions memo-actions">' +
        (canReview ? followButton('follow-review',
          state.followup?.task?.state === 'failed' && state.followup.task.reviewGroup === note.group ? '重试复盘' :
            latestReview ? '重新复盘' : '复盘本次沟通', 'data-group="' +
          escapeHtml(note.group) + '"' + (state.busy ? ' disabled' : '')) : '') +
        (canEdit ? followButton('follow-correct', '修正这条纪要', 'data-group="' + escapeHtml(note.group) + '"') : '') +
        '</div></article>';
    }).join('');
  }
  function followActions(picture, canEdit) {
    const stateIcons = { pending: 'clock', completed: 'checkCircle', cancelled: 'close', blocked: 'ban' };
    return picture.actions.map(item => {
      const stateKey = item.blocked ? 'blocked' : item.state;
      return '<article class="action-card" data-type="' + escapeHtml(item.type) + '" data-state="' + escapeHtml(stateKey) + '">' +
        '<div class="action-main"><span class="type-pill" data-type="' + escapeHtml(item.type) + '">' + escapeHtml(actionTypes[item.type] || '待核') +
        '</span><p>' + escapeHtml(item.text) + '</p></div><div class="action-foot"><small class="action-meta">' +
        '<span>' + icon('portrait', 11) + escapeHtml(item.owner.name) + '</span><span' + (item.at ? '' : ' class="is-placeholder"') + '>' + icon('calendar', 11) +
        escapeHtml(item.at ? followTime(item.at) : '未定时间') + '</span><span class="state-pill" data-state="' + escapeHtml(stateKey) + '">' +
        icon(stateIcons[stateKey] || 'circle', 11) + escapeHtml(item.blocked ? '联系受限' : actionStates[item.state]) + '</span></small>' +
        (canEdit && item.source === '销售已保存计划' && item.state === 'pending' && item.id !== 'existing-plan' ?
          followButton('follow-action', '记录结果', 'data-action-id="' + escapeHtml(item.id) + '"', 'secondary compact') : '') + '</div></article>';
    }).join('');
  }
  function followupRecommendationCard(advice) {
    if (!advice) return '';
    const when = advice.time;
    const timing = when ? ({ activation: '建议激活日', review: '内部回看日', appointment: '已确认预约', plan: '已保存内部计划' })[when.type] : '';
    const duration = advice.days == null ? '' : '最近一次销售跟进后已过 ' + advice.days + ' 天 · 未回复期间联系 ' + advice.attempts + ' 天';
    const basis = (advice.evidence || []).map(item => '<p>' + escapeHtml(item.label + ' · ' + followTime(item.at)) +
      '　「' + escapeHtml(item.text) + '」' + (active()?.messages.some(message => message.id === item.id) ?
        ' <button type="button" class="inline-evidence" data-evidence="' + escapeHtml(item.id) + '">查看原话</button>' : '') + '</p>').join('');
    const tone = { reply: 'orange', activate: 'blue', planned: 'indigo', delivery: 'green', pass: 'red', watch: 'gray', unknown: 'gray' }[advice.state] || 'blue';
    const glyph = { reply: 'flame', activate: 'zap', planned: 'calendar', delivery: 'checkCircle', pass: 'ban' }[advice.state] || 'flag';
    const row = (kind, glyphName, label, value) => '<div data-kind="' + kind + '"><dt>' + icon(glyphName, 12) + escapeHtml(label) + '</dt><dd' +
      (placeholderValue(value) ? ' class="is-placeholder"' : '') + '>' + escapeHtml(value) + '</dd></div>';
    return '<section class="analysis-block followup-recommendation" aria-label="跟进优先级" data-recommendation="' +
      escapeHtml(advice.state) + '" data-tone="' + tone + '"><header class="block-head"><h3>' + icon('flag', 13) + '跟进优先级</h3></header>' +
      '<strong class="rec-pill" data-tone="' + tone + '">' + icon(glyph, 13) + escapeHtml(advice.label) + '</strong>' +
      (duration ? '<div class="rec-timing" title="' + escapeHtml(duration) + '"><span class="time-pill">' + icon('clock', 11) + '已过 ' + escapeHtml(advice.days) +
        ' 天</span><span class="time-pill">' + icon('message', 11) + '联系 ' + escapeHtml(advice.attempts) + ' 天</span></div>' : '') +
      '<p class="rec-why">' + escapeHtml(advice.why) + '</p><dl class="rec-rows">' + row('blocker', 'alert', '卡点', advice.blocker) +
      row('action', 'bulb', '建议', advice.action) + (when ? row('time', 'calendar', timing, when.at ? followTime(when.at) : when.date) : '') +
      '</dl>' + fold('判断依据', basis) + '</section>';
  }

  function followupConflict(conflict, canEdit) {
    if (!conflict) return '';
    const paragraphs = lines => lines.map(line => '<p>' + escapeHtml(line) + '</p>').join('');
    const remote = conflict.feishu.map(block => (block.changed ? '已修改 · ' : '') + (block.text || '〔非文本或空白区块〕'));
    const removed = conflict.removed.map(block => block.text || '〔非文本或空白区块〕');
    const attrs = 'data-revision="' + escapeHtml(conflict.revision) + '" data-version="' + escapeHtml(conflict.version) + '"' +
      (state.busy ? ' disabled' : '');
    return '<section class="analysis-block followup-conflict" aria-label="飞书 AI 概览差异"><header class="block-head"><h3>' + icon('compare', 13) +
      '飞书 AI 概览差异</h3><small>核对版本 ' + escapeHtml(conflict.revision) + '</small></header>' +
      '<p class="conflict-hint">' + icon('alert', 13) + '飞书里的概览被人工改过，与 AI 拟写版不一致，请选择保留哪一版。</p><div class="followup-diff">' +
      '<section class="diff-feishu"><h4>' + icon('file', 12) + '飞书当前版</h4>' + (paragraphs(remote) || '<p class="is-placeholder">概览为空</p>') +
      (removed.length ? '<details><summary>已移除区块</summary>' + paragraphs(removed) + '</details>' : '') + '</section>' +
      '<section class="diff-ai"><h4>' + icon('sparkle', 12) + 'AI 拟写版</h4>' + paragraphs(conflict.ai) + '</section></div>' + (canEdit ? '<div class="actions">' +
      followButton('keep-feishu', '保留飞书人工版', attrs) + followButton('overwrite-ai', '用 AI 最新版覆盖', attrs) + '</div>' : '') + '</section>';
  }

  function renderFollowup() {
    const data = state.followup;
    const readError = state.followupError
      ? '<p class="followup-error" role="alert">' + escapeHtml(state.followupError) + '</p>' + followButton('follow-refresh', '刷新档案')
      : '';
    if (!data) return readError || '<p class="analysis-placeholder" role="status">正在读取客户跟进档案…</p>';
    const picture = data.picture;
    const current = picture.purchases.find(row => row.id === picture.activePurchaseId);
    const task = data.task;
    const running = ['queued', 'running'].includes(task?.state);
    const blocked = data.identityPending;
    const canOrganize = data.canOrganize ?? data.canEdit;
    const sync = data.sync;
    const feedback = state.followupFeedback;
    const pilot = data.testPublication;
    const label = feedback?.text || (task?.state === 'queued' ? data.runtime.ready ? '已排队，等候 Harness 开始' :
      (data.runtime.reason || '正在等待 Harness 连接') : task?.state === 'running' ? task.review ? 'Harness 正在复盘' : 'Harness 正在整理' :
      task?.state === 'failed' ? task.issue || '本次整理失败，请重试' : task?.state === 'cancelled' ? '本次整理已取消' :
      task?.state === 'superseded' ? '资料有变化，请重新发起整理' :
      blocked ? '客户身份待核对' : !data.coverage.total ? '暂无可整理的聊天或跟进' :
      data.stale ? (data.version ? '有资料待整理，已保存的纪要仍可查看' : '待整理') :
      task?.review && task.state === 'saved' ? '复盘已保存到跟进档案' :
      task?.noProgress ? '本轮没有值得新增的进展' : '已整理并保存到工作台');
    const syncLabel = sync?.synced ? '已同步' : sync?.issue || data.publicationBlock || followStatus[sync?.phase] || '待首次发布';
    const syncTone = sync?.synced ? 'green' : sync?.issue || data.publicationBlock || sync?.conflict ? 'red' : 'orange';
    const chip = (label, glyph, value, tone, wide = false) => '<div class="sync-chip' + (wide ? ' is-wide' : '') + '" data-tone="' + tone + '"><span class="sync-chip-label">' + icon(glyph, 12) +
      label + '</span><strong>' + icon(tone === 'green' ? 'checkCircle' : tone === 'red' ? 'alert' : 'clock', 11) + escapeHtml(value) + '</strong></div>';
    const receipt = (label, value, waiting, glyph = 'file', issue = false) => {
      const verified = value?.version === data.version && value;
      return chip(label, glyph, verified ? '已核对' : waiting, verified ? 'green' : issue ? 'red' : 'orange');
    };
    const statusTone = feedback?.error || task?.state === 'failed' ? 'red' : running || feedback?.pending ? 'blue' :
      blocked || data.stale || ['cancelled', 'superseded'].includes(task?.state) ? 'orange' : !data.coverage.total ? 'gray' : 'green';
    const subtitle = data.coverage.total ? '已整理 ' + data.coverage.done + '/' + data.coverage.total + (data.selectionMode ? ' 段会话已核对' : ' 组沟通资料') +
      (data.coverage.pending ? ' · 剩余 ' + data.coverage.pending + ' 组' : '') : '';
    const completedAt = task?.finishedAt && task.state === 'saved' ? '保存于 ' + followTime(task.finishedAt) : '';
    const retrySelection = data.selectionMode && data.coverage.pending > 0;
    const buttonLabel = feedback?.pending ? '正在提交…' : retrySelection ? '继续整理此会话' : '整理此会话';
    const retrySync = data.canEdit && data.targetConfigured && sync && !sync.synced && !data.publicationBlock && !sync.conflict
      ? followButton('follow-retry', '重试同步', state.busy ? 'disabled' : '', 'secondary compact') : '';
    const documentUrl = pilot?.receipt?.url || sync?.url;
    const allowedLink = url => /^https:\/\/(?:[a-z0-9-]+\.)?feishu\.cn\/(?:wiki|docx)\/[A-Za-z0-9_-]+$/i.test(url || '');
    const continuations = (sync?.document?.pages || []).filter(allowedLink);
    const blockers = current?.blockers?.join('、') || '待核对';
    const contactText = picture.contact.stopped ? '停止联系' : picture.contact.description || '按已确认渠道沟通';
    const purchaseRows = picture.purchases.map(row => {
      const grade = row.gradeCleared ? '' : row.grade || '';
      return '<li><span class="grade-badge" data-grade="' + escapeHtml(grade) + '">' +
        escapeHtml(row.gradeCleared ? '已清空' : grade ? grade + ' 类' : '待判断') + '</span><strong>' + escapeHtml(row.name) + '</strong><small>' +
        escapeHtml([row.gradeCleared ? '已人工清空' : grade ? '生效 ' + grade + ' 类' : '',
          row.gradeSource ? ({ manual: '人工', system: '系统', adopted: '人工采用' })[row.gradeSource] || '' : '',
          row.review ? '待复核' : '', row.suggestion ? 'AI 建议 ' + row.suggestion + ' 类' : ''].filter(Boolean).join(' · ')) + '</small></li>';
    }).join('');
    return '<section aria-label="客户跟进档案"><div class="followup-commands"><div class="actions">' +
      (canOrganize && !running ? followButton('follow-organize', buttonLabel, state.busy || blocked || !data.availableSources && !retrySelection ? 'disabled' : '', 'primary') : '') +
      ((data.canCancel ?? data.canEdit) && running ? followButton('follow-cancel', '取消整理', state.busy ? 'disabled' : '', 'secondary is-busy danger') : '') +
      (data.canEdit ? followButton('follow-add', '补充跟进') : '') + '</div><div class="actions">' + followButton('follow-full', '完整档案', '', 'secondary compact') +
      (pilot?.available ? followButton('follow-publish-test', '发布到飞书测试表',
        state.busy || blocked || running || data.stale || !data.version ? 'disabled' : '', 'secondary compact') : '') +
      (allowedLink(documentUrl) ? '<a class="button secondary compact" href="' + escapeHtml(documentUrl) + '" target="_blank" rel="noreferrer">' + icon('external', 13) + '打开飞书</a>' : '') +
      '</div></div><div class="analysis-block followup-status" data-tone="' + statusTone + '"><header class="block-head"><h3>' + icon('layers', 13) + '整理状态</h3>' +
      (subtitle ? '<small>' + escapeHtml(subtitle + (completedAt ? ' · ' + completedAt : '')) + '</small>' : '') + '</header>' +
      '<div class="status-line"><span class="status-dot" data-tone="' + statusTone + '" aria-hidden="true"></span><p role="' +
      (feedback?.error || task?.state === 'failed' ? 'alert" class="followup-error' : 'status') + '">' + escapeHtml(label) + '</p></div>' +
      '<div class="sync-grid">' + chip('飞书', 'link', syncLabel, syncTone, true) +
      receipt('图文纪要', sync?.document, sync?.conflict ? '概览待确认' : '待发布', 'file', Boolean(sync?.conflict)) +
      (sync?.tableSkipped ? chip('主表链接', 'table', '未启用', 'gray') :
        receipt('主表链接', sync?.table, sync?.tableIssue ? '待回写 · ' + sync.tableIssue : '待回写', 'table', Boolean(sync?.tableIssue))) +
      (data.acl?.status === 'acl-review-needed' ? chip('转接权限', 'lock', '待核查', 'red') :
        data.acl?.status === 'verified' ? chip('转接权限', 'lock', '已核对', 'green') : '') + '</div>' +
      (followupLocationUrl && (data.ownerLocation || (data.allowSelfSelectLocation && data.canEdit)) ? '<div class="followup-location-bar">' +
        (data.ownerLocation
          ? '<span class="followup-note">' + icon('folder', 12) + '归档目录：' + escapeHtml((data.ownerLocation.pathTitles || [data.ownerLocation.title]).join(' / ')) + '</span>' +
            (data.allowSelfSelectLocation && data.canEdit ? followButton('follow-location', '更换目录', '', 'secondary compact') : '')
          : '<span class="followup-error">' + icon('alert', 12) + '请先选择你在飞书知识库中的个人目录</span>' +
            followButton('follow-location', '选择我的飞书目录', '', 'primary compact')) + '</div>' : '') +
      (continuations.length ? '<details><summary>跟进纪要续篇</summary><ol>' + continuations.map((url, index) =>
        '<li><a href="' + escapeHtml(url) + '" target="_blank" rel="noreferrer">续篇 ' + (index + 1) + '</a></li>').join('') + '</ol></details>' : '') +
      (sync?.document?.overview === 'kept-feishu' ? '<p class="followup-note">' + icon('info', 12) + 'AI 概览已保留飞书人工版</p>' : '') +
      (data.acl?.status === 'acl-review-needed' ? '<p class="followup-error" role="alert">转接权限待核查 · ' +
        escapeHtml(data.acl.issues.join('；')) + '</p>' + followButton('follow-refresh', '刷新权限状态', '', 'secondary compact') : '') +
      (pilot?.available ? '<small class="sync-grid-title">测试表回执</small><div class="sync-grid">' + receipt('测试文档', pilot.document, '待发布') +
        receipt('测试 Bitable', pilot.table, pilot.tableIssue ? '待同步 · ' + pilot.tableIssue : '待同步', 'table', Boolean(pilot.tableIssue)) + '</div>' : '') +
      (retrySync ? '<div class="actions">' + retrySync + '</div>' : '') + readError + '</div>' +
      followupConflict(sync?.conflict, data.canEdit && !data.stale && !data.publicationBlock) +
      followupRecommendationCard(data.recommendation) + '<div class="analysis-block followup-overview"><h3>' + icon('detail', 13) + '当前概况</h3>' +
      '<div class="overview-pills"><span class="soft-pill">' + icon('portrait', 11) + escapeHtml(picture.owner.name) + '</span><span class="soft-pill" data-tone="blue">' +
      icon('flag', 11) + escapeHtml(picture.stage) + '</span><span class="soft-pill" data-tone="' + (picture.contact.stopped ? 'red' : picture.contact.description ? 'orange' : 'gray') +
      '">' + icon(picture.contact.stopped ? 'ban' : 'message', 11) + escapeHtml(contactText) + '</span></div><p' + ((data.minutes?.tldr || data.progress?.text) ? '' : ' class="is-placeholder"') + '>' +
      escapeHtml(data.minutes?.tldr || data.progress?.text || '尚无已整理的实际结果') + '</p>' +
      (purchaseRows ? '<ul class="purchase-mini">' + purchaseRows + '</ul>' : '') + '</div>' +
      '<div class="analysis-block followup-actions"><header class="block-head"><h3>' + icon('checkCircle', 13) + '下一步安排</h3>' +
      (data.canEdit ? followButton('follow-plan', '新增安排', '', 'secondary compact') : '') + '</header>' +
      (followActions(picture, data.canEdit) || '<p class="is-placeholder">暂无已保存安排</p>') + '</div>' +
      '<div class="analysis-block followup-blockers"' + (placeholderValue(blockers) ? ' data-empty="true"' : '') + '><h3>' + icon('alert', 13) + '主要卡点</h3><p' +
      (placeholderValue(blockers) ? ' class="is-placeholder"' : '') + '>' + escapeHtml(blockers) + '</p></div><h3 class="timeline-heading">' + icon('clock', 13) + '最近纪要</h3>' +
      (data.notes.length ? '<div class="memo-timeline">' + memoRows(data.notes.slice(0, 4), data.canEdit, canOrganize && !running && !blocked) + '</div>'
        : '<p class="is-placeholder memo-empty">尚无已整理纪要。可以补录或整理已有聊天。</p>') + '</section>';
  }

  async function writeFollowup(body) {
    if (state.busy || lifecycle.signal.aborted) return;
    const id = state.leadId;
    state.busy = 'followup';
    const organizing = ['organize', 'organize-conversation'].includes(body.action);
    state.followupFeedback = organizing ? { text: '正在提交整理请求…', pending: true } : body.action === 'review-followup' ?
      { text: '正在提交复盘请求…', pending: true } : body.action === 'publish-test' ?
      { text: 'Harness 正在核对并写入飞书测试表…', pending: true } : null;
    ++followupRequest;
    clearTimeout(followupPoll);
    notify('');
    if (!dialog.open) paintAssistant();
    try {
      const inputVersion = state.followup?.inputVersion;
      if (body.action === 'backfill') {
        const endpoint = chatEndpoint.endsWith('/chat') ? chatEndpoint.replace(/chat$/, 'daily') : '/api/sales/daily';
        const res = await fetch(endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, signal: lifecycle.signal,
          body: JSON.stringify({ id, ...body }) });
        onSession?.(res);
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '补录未完成');
      } else {
        const result = await followRequest({}, { ...body, inputVersion });
        if (id !== state.leadId || lifecycle.signal.aborted) return;
        state.followup = result;
        state.followupFeedback = result.organizeResult === 'no-new-sources' ? { text: '当前会话暂无新增聊天，已有纪要可继续查看。' } :
          result.testPublished ? { text: 'Harness 已发布，飞书正文和原行均已核对。' } :
          result.organizeResult === 'up-to-date' ? { text: '档案已是最新，可直接查看已保存的纪要。' } : null;
      }
      if (id !== state.leadId || lifecycle.signal.aborted) return;
      if (dialog.open) dialog.close();
      await readFollowup();
    } catch (error) {
      if (id !== state.leadId || lifecycle.signal.aborted) return;
      if (dialog.open && byId('dialog-error')) byId('dialog-error').textContent = error.message;
      else state.followupFeedback = { text: error.message, error: true };
      if (error.status === 409 && ['keep-feishu', 'overwrite-ai'].includes(body.action)) await readFollowup();
    } finally { state.busy = ''; if (!lifecycle.signal.aborted) paintAssistant(); }
  }

  async function fullFollowup(query = {}) {
    try {
      const id = state.leadId, data = await followRequest(query);
      if (id !== state.leadId || lifecycle.signal.aborted) return;
      const filters = '<form class="case-fields" data-form="follow-filter"><label>发生日期<input name="date" type="date" value="' +
        escapeHtml(query.date || '') + '"></label><label>渠道<select name="channel"><option value="">全部</option>' +
        ['企微', '电话', '会议', '线下', '其他'].map(channel => '<option' + (channel === query.channel ? ' selected' : '') + '>' + channel + '</option>').join('') +
        '</select></label><label>购买事项<select name="purchase"><option value="">全部</option>' +
        data.picture.purchases.map(item => '<option value="' + escapeHtml(item.id) + '"' + (item.id === query.purchase ? ' selected' : '') +
          '>' + escapeHtml(item.name) + '</option>').join('') + '</select></label><button type="submit" class="button secondary">筛选</button></form>';
      const controls = data.next == null ? '' : followButton('follow-next', '下一页', 'data-offset="' + data.next + '"');
      const memos = memoRows(data.notes, data.canEdit, data.canOrganize && !data.identityPending && !['queued', 'running'].includes(data.task?.state));
      const body = '<p>' + escapeHtml(data.progress?.text || '暂无已整理结果') + '</p>' + followActions(data.picture, data.canEdit) +
        filters + (memos ? '<div class="memo-timeline">' + memos + '</div>' : '<p class="is-placeholder">这个范围没有已整理的记录。</p>') + controls;
      if (dialog.open) dialog.close();
      showDialog('完整客户跟进档案', body);
    } catch (error) { notify(error.message, true); }
  }

  function followForm(command, trigger) {
    if (!state.followup?.canEdit) return;
    if (dialog.open) dialog.close();
    const purchaseOptions = '<label>购买事项<select name="purchaseId"><option value="">暂未归属</option>' +
      state.followup.picture.purchases.map(item => '<option value="' + escapeHtml(item.id) + '">' + escapeHtml(item.name) + '</option>').join('') + '</select></label>';
    const formByCommand = {
      'follow-add': ['补充跟进', 'backfill', '<label>实际发生时间<input type="datetime-local" name="occurredAt" required></label>' +
        '<label>沟通方式<select name="channel"><option>电话</option><option>会议</option><option>线下</option><option>其他</option></select></label>' +
        '<label>发生了什么<textarea name="note" required maxlength="500"></textarea></label>'],
      'follow-plan': ['新增安排', 'plan', '<label>内容<input name="text" required maxlength="220"></label>' + purchaseOptions +
        '<label>计划时间<input name="at" type="datetime-local"></label>' +
        '<label>联系渠道<select name="channel"><option value="">请选择</option><option>微信</option><option>文字</option><option>电话</option></select></label>' +
        '<label><input type="checkbox" name="internal" checked>内部安排</label>'],
      'follow-correct': ['修正纪要', 'correct', '<input type="hidden" name="group" value="' + escapeHtml(trigger.group) +
        '"><label>修正内容<textarea name="text" maxlength="360"></textarea></label>'],
      'follow-action': ['记录行动结果', 'action-state', '<input type="hidden" name="actionId" value="' + escapeHtml(trigger.actionId) +
        '"><label>状态<select name="state"><option value="completed">已完成</option><option value="cancelled">已取消</option></select></label>' +
        '<label>完成依据或取消说明<input name="proof" maxlength="240"></label>'],
    };
    const [title, action, contents] = formByCommand[command];
    showDialog(title, '<form data-form="follow-write" data-action="' + action + '" class="case-fields">' +
      contents + '<button class="button primary" type="submit">保存</button></form>');
    if (action === 'backfill') dialog.querySelector('input[name="occurredAt"]').value =
      chartDate.format(new Date()) + 'T' + time.format(new Date());
  }

  const locState = { stack: [], parent: '', allowCreate: false };
  async function openFollowupLocationPicker(parent = '', nextStack = []) {
    if (!followupLocationUrl) return;
    try {
      const [infoRes, treeRes] = await Promise.all([
        fetch(followupLocationUrl, { signal: lifecycle.signal }),
        fetch(followupLocationUrl + '?' + new URLSearchParams({ view: 'tree', ...(parent && { parent }) }), { signal: lifecycle.signal }),
      ]);
      onSession?.(infoRes); onSession?.(treeRes);
      const info = await infoRes.json();
      const tree = await treeRes.json();
      if (!infoRes.ok) throw new Error(info.error || '无法读取飞书知识库配置');
      if (!treeRes.ok) throw new Error(tree.error || '无法读取飞书知识库目录');
      locState.stack = nextStack;
      locState.parent = tree.parent || '';
      locState.allowCreate = Boolean(info.allowCreateFolder);
      const crumb = tree.breadcrumb?.length ? tree.breadcrumb.join(' / ') : (tree.spaceName || '知识库根目录');
      const rows = (tree.nodes || []).map(node => '<li class="loc-node"><strong>' + icon('folder', 13) + escapeHtml(node.title) + '</strong><span class="actions">' +
        (node.isMine ? '<span class="soft-pill" data-tone="green">当前已选</span>' :
          node.claimedByOther ? '<span class="soft-pill" data-tone="orange">已被 ' + escapeHtml(node.ownerName || '同事') + ' 使用</span>' :
            '<button type="button" class="button primary compact" data-command="follow-loc-pick" data-token="' + escapeHtml(node.nodeToken) + '">选为我的目录</button>') +
        (node.hasChild ? '<button type="button" class="button secondary compact" data-command="follow-loc-open" data-token="' +
          escapeHtml(node.nodeToken) + '" data-title="' + escapeHtml(node.title) + '">进入下级</button>' : '') + '</span></li>').join('');
      const body = '<p class="followup-note">当前位置：' + escapeHtml(crumb) + '</p>' +
        (nextStack.length ? '<div class="actions"><button type="button" class="button secondary compact" data-command="follow-loc-back">返回上一级</button></div>' : '') +
        (rows ? '<ul class="loc-list">' + rows + '</ul>' : '<p class="is-placeholder">当前目录下暂无子节点。</p>') +
        (info.allowCreateFolder ? '<form data-form="follow-loc-create" class="case-fields"><label>在此处新建我的个人目录<input name="title" maxlength="80" required placeholder="例如：张三｜客户跟进"></label><button type="submit" class="button secondary">新建并绑定</button></form>' : '') +
        '<form data-form="follow-loc-url" class="case-fields"><label>或粘贴飞书知识库目录链接<input name="url" required placeholder="https://xxx.feishu.cn/wiki/..."></label><button type="submit" class="button secondary">按链接绑定</button></form>';
      if (dialog.open) dialog.close();
      showDialog('选择我的飞书知识库目录', body);
    } catch (error) {
      if (dialog.open && byId('dialog-error')) byId('dialog-error').textContent = error.message;
      else state.followupFeedback = { text: error.message, error: true }, paintAssistant();
    }
  }
  async function saveFollowupLocation(payload) {
    if (!followupLocationUrl) return;
    try {
      const res = await fetch(followupLocationUrl, { method: 'POST', headers: { 'content-type': 'application/json' },
        signal: lifecycle.signal, body: JSON.stringify(payload) });
      onSession?.(res);
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '目录绑定失败');
      if (dialog.open) dialog.close();
      state.followupFeedback = { text: data.created ? '已新建并绑定你的飞书目录' : '已绑定你的飞书目录' };
      await readFollowup();
    } catch (error) {
      if (dialog.open && byId('dialog-error')) byId('dialog-error').textContent = error.message;
      else state.followupFeedback = { text: error.message, error: true }, paintAssistant();
    }
  }

  function paintAssistant() {
    const container = byId('analysis');
    const reviewTab = byId('tab-review');
    if (reviewTab) reviewTab.hidden = state.actor !== 'manager';
    const lead = active();
    const followTask = state.followup?.task;
    const reply = lead && analysisFor('reply');
    const dots = {
      portrait: lead && (analysisFor('portrait')?.stale || analysisFor('portrait')?.legacy) ? 'orange' : '',
      followup: ['queued', 'running'].includes(followTask?.state) ? 'blue-pulse' :
        followTask?.state === 'failed' || state.followup?.sync?.conflict || state.followup?.acl?.status === 'acl-review-needed' || state.followupError ? 'red' :
          state.followup?.stale ? 'orange' : '',
      reply: reply?.stale ? 'orange' : reply || state.selectedMessage ? 'blue' : '',
      review: lead && analysisFor('review')?.stale ? 'orange' : '',
    };
    byId('assistant-tabs').querySelectorAll('[data-tab]').forEach(button => {
      const selected = button.dataset.tab === state.tab;
      button.setAttribute('aria-selected', String(selected));
      button.tabIndex = selected ? 0 : -1;
      const dot = button.querySelector('.tab-dot');
      if (dot) {
        if (dots[button.dataset.tab]) dot.dataset.tone = dots[button.dataset.tab];
        else delete dot.dataset.tone;
      }
    });
    container.setAttribute('aria-labelledby', scopedId('tab-' + state.tab));
    if (state.tab === 'portrait') container.innerHTML = renderPortrait();
    else if (state.tab === 'followup') container.innerHTML = renderFollowup();
    else if (state.tab === 'detail') container.innerHTML = renderDetail();
    else if (state.tab === 'review' && state.actor === 'manager') {
      container.innerHTML = renderAdvice('review') + '<h3 class="case-library-heading">案例库</h3>' + renderCases();
    } else if (state.tab === 'cases' && !embedded) container.innerHTML = renderCases();
    else container.innerHTML = renderAdvice('reply');
    if (prefix) {
      container.querySelectorAll('[id]').forEach(element => { element.id = scopedId(element.id); });
      container.querySelectorAll('label[for]').forEach(label => { label.htmlFor = scopedId(label.htmlFor); });
    }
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
    if (tab === 'followup') void readFollowup();
  }

  function showDialog(title, body) {
    byId('dialog-content').innerHTML = scopedMarkup(`<section class="dialog-inner">
      <header class="dialog-head"><h2 id="dialog-title">${escapeHtml(title)}</h2>
        <button type="button" class="dialog-close" data-command="close" aria-label="关闭">${icon('close', 16)}</button></header>
      <div class="dialog-body">${body}<p id="dialog-error" class="dialog-error" role="alert"></p></div></section>`);
    dialog.setAttribute('aria-labelledby', scopedId('dialog-title'));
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
      const button = byId('analysis').querySelector('[data-command="copy"]');
      if (button && !lifecycle.signal.aborted) {
        const original = button.innerHTML;
        button.dataset.copied = 'true';
        button.innerHTML = icon('check') + '已复制';
        clearTimeout(copiedTimer);
        copiedTimer = setTimeout(() => {
          if (!button.isConnected) return;
          delete button.dataset.copied;
          button.innerHTML = original;
        }, 2000);
      }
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
    if (data.message) {
      if (state.busy) return;
      state.selectedMessage = data.message;
      paintSelection();
      button.scrollIntoView({ block: 'nearest' });
      const message = active()?.messages.find(item => item.id === data.message);
      if (embedded && replyable(message)) {
        chooseTab('reply');
        mobilePane('assistant');
        const result = active().replyHistory?.find(item => replyTarget(item) === message.id && !item.stale);
        if (result) {
          state.selectedAnalysis.set(state.leadId + ':reply', result.id);
          paintAssistant();
        } else void action('reply', { messageId: message.id });
      }
      return;
    }
    if (data.evidence) {
      if (assistantOnly && onEvidence) { onEvidence(data.evidence); return; }
      focusEvidence(data.evidence);
      return;
    }
    if (data.caseLink) {
      chooseTab(embedded ? state.actor === 'manager' ? 'review' : 'reply' : 'cases');
      const item = byId('analysis').querySelector('[data-case="' + CSS.escape(data.caseLink) + '"]');
      if (item?.parentElement.closest('details')) item.parentElement.closest('details').open = true;
      const body = item?.querySelector('details');
      if (body) body.open = true;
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
      case 'sync-wecom': void syncWeCom(); break;
      case 'detail': onOpenDetail?.(); break;
      case 'phone': onOpenPhone?.(); break;
      case 'portrait': void action('portrait', { refresh: (active()?.portraitHistory || []).some(item => item.unified && !item.stale) }); break;
      case 'review': void action('review', { messageId: state.selectedMessage }); break;
      case 'reply': {
        const target = defaultReplyTarget(active(), state.selectedMessage, replyTarget(analysisFor('reply')));
        void action('reply', { messageId: target?.id });
        break;
      }
      case 'copy': void copyDraft(); break;
      case 'purchase': purchaseCommand(data); break;
      case 'follow-refresh': void readFollowup(); break;
      case 'follow-location': void openFollowupLocationPicker('', []); break;
      case 'follow-loc-open': void openFollowupLocationPicker(data.token, [...locState.stack, { token: data.token, title: data.title }]); break;
      case 'follow-loc-back': {
        const prev = locState.stack.slice(0, -1);
        void openFollowupLocationPicker(prev.at(-1)?.token || '', prev);
        break;
      }
      case 'follow-loc-pick': void saveFollowupLocation({ action: 'select', nodeToken: data.token }); break;
      case 'follow-organize': void writeFollowup({ action: 'organize-conversation' }); break;
      case 'follow-cancel': void writeFollowup({ action: 'cancel' }); break;
      case 'follow-review': void writeFollowup({ action: 'review-followup', group: data.group }); break;
      case 'follow-retry': void writeFollowup({ action: 'retry-sync' }); break;
      case 'keep-feishu':
      case 'overwrite-ai': void writeFollowup({ action: data.command, revision: Number(data.revision), version: data.version }); break;
      case 'follow-publish-test': void writeFollowup({ action: 'publish-test', version: state.followup?.version }); break;
      case 'follow-full': void fullFollowup(); break;
      case 'follow-next': {
        const filter = dialog.querySelector('[data-form="follow-filter"]');
        void fullFollowup({ ...Object.fromEntries(new FormData(filter)), offset: data.offset });
        break;
      }
      case 'follow-add':
      case 'follow-plan':
      case 'follow-correct':
      case 'follow-action': followForm(data.command, data); break;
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
    if (form.dataset.form === 'follow-filter') { void fullFollowup(fields); return; }
    if (form.dataset.form === 'follow-loc-create') { void saveFollowupLocation({ action: 'create', parentToken: locState.parent, title: fields.title }); return; }
    if (form.dataset.form === 'follow-loc-url') { void saveFollowupLocation({ action: 'select', url: fields.url }); return; }
    if (form.dataset.form === 'follow-write') {
      void writeFollowup({ ...fields, action: form.dataset.action, internal: fields.internal === 'on' });
      return;
    }
    if (form.dataset.form === 'purchase-decision' || form.dataset.form === 'purchase-fact') {
      fields.mode = form.dataset.form === 'purchase-decision' ? fields.grade ? 'manual' : 'clear' : fields.restore ? 'restore' : 'manual';
      void updatePurchase(form.dataset.form, fields);
      return;
    }
    if (form.dataset.form === 'sync-wecom') {
      dialog.close();
      void syncWeCom(fields.device);
      return;
    }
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
  byId('analysis').addEventListener('input', event => {
    if (event.target.id !== scopedId('draft-text')) return;
    rememberDraft();
    const count = byId('draft-count');
    if (count) count.textContent = Array.from(event.target.value.trim()).length + ' 字';
  });
  byId('analysis').addEventListener('change', event => {
    if (event.target.id !== scopedId('analysis-history')) return;
    rememberDraft();
    state.selectedAnalysis.set(state.leadId + ':' + state.tab, event.target.value);
    paintAssistant();
    byId('analysis-history')?.focus();
  });
  byId('reload')?.addEventListener('click', () => { void load(); });
  roleSelect?.addEventListener('change', () => { void load('', { actor: roleSelect.value }); });
  if (autoRefresh) {
    const timer = setInterval(() => { if (!state.syncing) void refreshTimeline(); }, 60000);
    lifecycle.signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    document.addEventListener('sales-recordings-changed', () => { void refreshTimeline(); }, { signal: lifecycle.signal });
  }
  void load().then(() => {
    if (lifecycle.signal.aborted || !active()) return;
    if (initialMessage && state.selectedMessage) focusEvidence(state.selectedMessage);
    if (generateOnOpen && (active().messages.some(item => item.text) || active().followups.length)) void action('reply');
  });
  const release = () => {
    rememberDraft();
    lifecycle.abort();
    clearTimeout(followupPoll);
    clearTimeout(timelineRefreshTimer);
    clearTimeout(copiedTimer);
    root.replaceChildren();
  };
  return Object.assign(release, { refresh: refreshTimeline });
}

const standalone = typeof document === 'undefined' ? null : document.querySelector('[data-chat-standalone]');
if (standalone) {
  const params = new URLSearchParams(location.search);
  mountChatWorkspace(standalone, { actor: params.get('actor') || 'manager', leadId: params.get('lead') || '' });
}

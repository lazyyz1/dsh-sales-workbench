    const brainPath = '/api/boss-board/v1/brain';
    const emptyChat = () => ({ list:[], id:'', turns:[], draft:'', pending:'', busy:'', error:'', expanded:false });
    const validConversation = id => typeof id === 'string' && /^[\w-]{1,128}$/.test(id);
    const progressStages = [
      { stage:'verifying_scope', label:'核验老板权限与业务日' },
      { stage:'planning', label:'理解问题与规划查询' },
      { stage:'calling_tools', label:'核对实时只读工具数据' },
      { stage:'synthesizing', label:'汇总脱敏真数卡片' },
    ];
    const progressStageMap = new Map(progressStages.map(item => [item.stage, item.label]));
    const defaultProgress = clientRequestId => ({
      clientRequestId, state:'running', stage:'verifying_scope', round:0, pendingSync:true,
      steps:progressStages.map((item, i) => ({ ...item, status:i === 0 ? 'active' : 'pending' })),
    });
    function normalizeBrainProgress(raw, expectedId) {
      if (!raw || typeof raw !== 'object' || raw.clientRequestId !== expectedId) return null;
      if (!['running','completed','degraded','failed','aborted'].includes(raw.state)) return null;
      const stage = progressStageMap.has(raw.stage) ? raw.stage : null;
      const steps = Array.isArray(raw.steps)
        ? raw.steps.filter(step => step && progressStageMap.has(step.stage) &&
            ['pending','active','done','failed'].includes(step.status))
            .map(step => ({
              stage:step.stage,
              label:typeof step.label === 'string' && step.label.trim() ? step.label.trim().slice(0,40) : progressStageMap.get(step.stage),
              status:step.status,
              ...(step.stage === 'calling_tools' && Array.isArray(step.tools) && {
                tools:step.tools.filter(t => t && typeof t.toolId === 'string' && typeof t.title === 'string' &&
                  ['running','done','failed'].includes(t.status)).slice(0,8).map(t => ({
                  toolId:t.toolId.slice(0,64),
                  department:typeof t.department === 'string' ? t.department.slice(0,32) : '',
                  title:t.title.trim().slice(0,40),
                  status:t.status,
                })),
              }),
            }))
        : [];
      return {
        clientRequestId:expectedId, state:raw.state, stage,
        round:Number.isSafeInteger(raw.round) && raw.round >= 0 ? raw.round : 0,
        steps:steps.length ? steps : defaultProgress(expectedId).steps,
        pendingSync:false,
      };
    }

    // Keep conversation state above the tab views. Snapshot refresh hides it
    // until meta revalidates the same login, without cancelling a running turn.
    function useBossBrain(selectedTab, setSelectedTab, onSessionExpired) {
      const probeRequest = useRef(null);
      const session = useRef(null);
      const activeRun = useRef({ token:0, controller:null, timer:null, clientRequestId:'' });
      const [meta, setMeta] = useState(null);
      const [chat, setChat] = useState(emptyChat);
      const [progress, setProgress] = useState(null);
      const update = patch => setChat(old => ({ ...old, ...patch }));
      const current = session.current;
      const live = () => current && current === session.current && !current.controller.signal.aborted;
      const interactive = () => live() && probeRequest.current && !current.locked;
      const voice = useBrainVoice(meta?.voiceInputEnabled === true, interactive, setChat,
        (blob, signal) => request('/voice-transcribe', 'POST', blob, brainPath, signal));

      function stopActiveTurn(abort = false) {
        const run = activeRun.current;
        if (run.timer) {
          clearTimeout(run.timer);
          run.timer = null;
        }
        if (abort) {
          run.token++;
          run.controller?.abort();
          run.controller = null;
          run.clientRequestId = '';
        }
        setProgress(null);
      }

      function suspend() {
        voice.cancel();
        probeRequest.current?.abort();
        probeRequest.current = null;
        setMeta(null);
      }
      function reset() {
        stopActiveTurn(true);
        suspend();
        session.current?.controller.abort();
        session.current = null;
        setChat(emptyChat());
        setSelectedTab(tab => tab === 'brain' ? 'overview' : tab);
      }
      useEffect(() => () => {
        stopActiveTurn(true);
        voice.cancel();
        probeRequest.current?.abort();
        session.current?.controller.abort();
      }, []);

      async function probe() {
        suspend();
        const controller = new AbortController();
        probeRequest.current = controller;
        try {
          const result = await fetchBoardJson(brainPath + '/meta', controller.signal, { redirect:'error' });
          if (controller.signal.aborted) return;
          if (result.enabled !== true) return reset();
          if (!session.current || session.current.contextId !== result.contextId) {
            session.current?.controller.abort();
            session.current = { contextId:result.contextId, controller:new AbortController(), revision:0 };
            setChat(emptyChat());
          }
          setMeta(result);
        } catch (error) {
          if (controller.signal.aborted) return;
          reset();
          if (error.status === 401) onSessionExpired?.();
        }
      }

      async function request(path, method = 'GET', body, root = brainPath, operationSignal) {
        if (!live()) throw Error();
        const sessionSignal = current.controller.signal;
        const signal = operationSignal ? AbortSignal.any([sessionSignal, operationSignal]) : sessionSignal;
        const wav = path === '/voice-transcribe';
        const headers = {};
        if (current.contextId) headers['x-boss-brain-context'] = current.contextId;
        if (body) headers['content-type'] = wav ? 'audio/wav' : 'application/json';
        try {
          return await fetchBoardJson(root + path, signal,
            { method, headers, body:wav ? body : JSON.stringify(body), redirect:'error' });
        } catch (error) {
          if (signal.aborted) throw error;
          if (live() && root === directiveRoot && error.status === 404) {
            setMeta(old => old && { ...old, directivesEnabled:false, assignees:undefined });
            throw error;
          }
          if (live() && [401,403,404].includes(error.status)) {
            const recheck = error.status === 404 && probeRequest.current && !document.hidden;
            reset();
            if (error.status === 401) onSessionExpired?.();
            // A deleted conversation and a disabled entry both return 404.
            if (recheck) probe();
          }
          throw error;
        }
      }
      async function loadList() {
        const revision = ++current.revision;
        try {
          const data = await request('/conversations');
          if (live() && current.revision === revision)
            update({ list:data.conversations.filter(row => validConversation(row.id)).slice(0,20) });
        } catch {
          if (live() && current.revision === revision) update({ error:'最近问答加载失败，请稍后重试。' });
        }
      }
      useEffect(() => {
        if (meta && selectedTab === 'brain' && live() && !current.locked) loadList();
      }, [meta, selectedTab]);

      async function perform(busy, action, pending = '') {
        if (!interactive()) return;
        const lockId = current.lockId = (current.lockId || 0) + 1;
        current.locked = true;
        update({ busy, pending, error:'', expanded:false });
        try {
          await action();
        } catch (error) {
          if (!live() || current.lockId !== lockId) return;
          const message = error.status && /[\u4e00-\u9fff]/.test(error.message) ? error.message
            : busy === '发送中' ? '网络异常，未能确认回答。请先查看最近问答，避免重复提问。' : '网络异常，请稍后重试。';
          update({ error:message });
        } finally {
          if (current.lockId === lockId) {
            current.locked = false;
            if (live()) update({ busy:'', pending:'' });
          }
        }
      }
      function start() {
        if (!interactive()) return;
        stopActiveTurn(true);
        voice.cancel();
        setChat(old => ({ ...emptyChat(), list:old.list }));
      }
      function open(id) {
        return perform('读取中', async () => {
          stopActiveTurn(true);
          voice.cancel();
          const data = await request('/conversations/' + id);
          if (!live()) return;
          if (data.conversation.id !== id || !Array.isArray(data.turns)) throw Error();
          update({ id, turns:data.turns, draft:'' });
        });
      }
      function remove(row) {
        if (!interactive()) return;
        return perform('删除中', async () => {
          stopActiveTurn(true);
          voice.cancel();
          const data = await request('/conversations/' + row.id, 'DELETE');
          if (!live() || !data.deleted) return;
          setChat(old => ({ ...(old.id === row.id ? emptyChat() : old), list:old.list.filter(item => item.id !== row.id) }));
          loadList();
        });
      }
      function pollProgress(clientRequestId, runToken, signal) {
        const headers = current?.contextId ? { 'x-boss-brain-context':current.contextId } : {};
        async function step() {
          if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
          try {
            const raw = await fetchBoardJson(brainPath + '/progress/' + encodeURIComponent(clientRequestId),
              signal, { method:'GET', headers, redirect:'error' });
            if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
            const parsed = normalizeBrainProgress(raw, clientRequestId);
            if (parsed) {
              setProgress(parsed);
              if (parsed.state !== 'running') return;
            }
          } catch (error) {
            if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
            // Progress 404 (not registered yet or already cleaned) must NEVER clear the active conversation.
            if (error.status === 401 || error.status === 403) {
              reset();
              if (error.status === 401) onSessionExpired?.();
              return;
            }
            if (error.status !== 404) return;
          }
          if (signal.aborted || !live() || activeRun.current.token !== runToken) return;
          activeRun.current.timer = setTimeout(step, 700);
        }
        activeRun.current.timer = setTimeout(step, 350);
      }

      function cancelSend() {
        if (!live() || !activeRun.current.controller) return;
        current.lockId = (current.lockId || 0) + 1;
        stopActiveTurn(true);
        current.locked = false;
        update({ busy:'', pending:'', error:'' });
      }

      function send(text) {
        const message = text.trim();
        if (!message || voice.isActive()) return;
        return perform('发送中', async () => {
          const idempotencyKey = crypto.randomUUID();
          const progressEnabled = meta?.turnProgressEnabled === true;
          const clientRequestId = progressEnabled ? 'req_' + crypto.randomUUID().replaceAll('-', '').slice(0, 24) : '';
          const body = { message, idempotencyKey, ...(chat.id && { conversationId:chat.id }),
            ...(progressEnabled && { clientRequestId }) };
          const turnController = new AbortController();
          const runToken = ++activeRun.current.token;
          if (activeRun.current.timer) clearTimeout(activeRun.current.timer);
          activeRun.current = { token:runToken, controller:turnController, timer:null, clientRequestId };
          if (progressEnabled) {
            setProgress(defaultProgress(clientRequestId));
            pollProgress(clientRequestId, runToken, AbortSignal.any([current.controller.signal, turnController.signal]));
          }
          try {
            const payload = await request('/chat', 'POST', body, brainPath, turnController.signal);
            if (!live() || activeRun.current.token !== runToken) return;
            const id = payload.conversationId;
            if (!validConversation(id) || (chat.id && chat.id !== id)) throw Error();
            if (Array.isArray(payload.draftDirectives) && payload.draftDirectives.length)
              current.syncDrafts?.(payload.draftDirectives);
            update({ id, draft:text === chat.draft ? '' : chat.draft,
              turns:[...chat.turns, { id:idempotencyKey, role:'user', content:message },
                { id:payload.turnId, role:'assistant', content:payload.answer, payload }] });
            loadList();
          } catch (error) {
            if (turnController.signal.aborted && activeRun.current.token !== runToken) return;
            throw error;
          } finally {
            if (activeRun.current.token === runToken) {
              if (activeRun.current.timer) clearTimeout(activeRun.current.timer);
              activeRun.current.timer = null;
              activeRun.current.controller = null;
              activeRun.current.clientRequestId = '';
              setProgress(null);
            }
          }
        }, message);
      }
      return { meta, chat, progress, voice, reset, suspend, probe, start, open, remove, send, cancelSend,
        attachDraftSync(syncDrafts) {
          if (!live()) return;
          current.syncDrafts = syncDrafts;
          return () => { if (current.syncDrafts === syncDrafts) delete current.syncDrafts; };
        },
        requestDirective:(path, method, body) => request(path, method, body, directiveRoot),
        edit:draft => { if (interactive()) update({ draft }); },
        toggle:() => { if (interactive()) update({ expanded:!chat.expanded }); } };
    }

    function brainText(content) {
      const inline = text => text.split(/(\*\*[^*\n]+\*\*)/g).map((part, i) =>
        i % 2 ? h('strong', { key:i }, part.slice(2,-2)) : part);
      const blocks = [];
      let list;
      for (const line of content.split(/\r?\n/)) {
        const bullet = line.match(/^\s*([-*+]|\d+[.)、])\s+(.+)/);
        if (bullet) {
          const tag = /^\d/.test(bullet[1]) ? 'ol' : 'ul';
          if (list?.tag !== tag) {
            list = { tag, items:[] };
            blocks.push(list);
          }
          list.items.push(h('li', { key:list.items.length }, ...inline(bullet[2])));
        } else {
          list = null;
          if (!line.trim()) continue;
          const heading = line.match(/^#{1,6}\s+(.+)/);
          blocks.push({ tag:heading ? 'h3' : 'p', items:inline(heading ? heading[1] : line) });
        }
      }
      return blocks.map(({ tag, items }, i) => h(tag, { key:'t-' + i }, ...items));
    }

    function brainMetrics(toolId, data) {
      const { flow, companyCohort:c } = data;
      const risk = value => value > 0 ? 'red' : 'green';
      const due = value => value > 0 ? 'orange' : 'teal';
      switch (toolId) {
        case 'directives.status.v1': {
          const c = data.counts || {};
          const open = Number.isFinite(c.dispatched) && Number.isFinite(c.accepted) ? c.dispatched + c.accepted : null;
          return [['进行中', open, 'blue'], ['已完成', c.completed, 'green'],
            ['已逾期', c.overdue, risk(c.overdue)], ['草稿', c.draft, 'indigo']];
        }
        case 'sales.summary.v1': return [
          ...(data.customerPool ? [
            ['累计总客资', data.customerPool.total, 'indigo'],
            ['已上传材料', data.customerPool.uploadedTotal, 'teal'],
          ] : []),
          ['新客', flow?.newCustomers, 'blue'], ['有效沟通', flow?.effectiveComm, 'green'],
          ['电话', flow?.phoneCalls, 'teal'], ['确认成交', flow?.dealsConfirmed, 'indigo'],
        ];
        case 'sales.focusCustomers.v1': return [['S/A 在跟', data.totalPipeline, 'blue'], ['S 级', data.byGrade?.S, 'orange'],
          ['A 级', data.byGrade?.A, 'indigo'], ['已逾期', data.overduePipelineCount, risk(data.overduePipelineCount)],
          ['七天截图提示', data.screenshotSuggested7d, 'teal']];
        case 'sales.cohort.v1': return [['同批新客', c?.total, 'blue'], ['有依据', c?.followed, 'green'],
          ['时间待核', c?.timePending, 'teal'], ['仅尝试', c?.attemptOnly, 'orange'],
          ['暂无依据', c?.noEvidence, risk(c?.noEvidence)], ['可核对', c?.actionable, risk(c?.actionable)]];
        case 'sales.workItems.v1': return [
          ['待核截图', data.materialPending?.pendingScreenshots, 'blue'],
          ['逾期计划', data.scheduledPlans?.overduePlans, risk(data.scheduledPlans?.overduePlans)],
          ['今日到期', data.scheduledPlans?.dueTodayPlans, due(data.scheduledPlans?.dueTodayPlans)],
          ['同批待核', data.cohortReview?.actionableCount, due(data.cohortReview?.actionableCount)],
          ['待认领', data.ownershipAndIntake?.unclaimedHeld, 'blue'], ['归属冲突', data.ownershipAndIntake?.conflictHeld, 'blue'],
          ['红线未处置', data.complianceAndRisk?.redlineOpen, risk(data.complianceAndRisk?.redlineOpen)]];
        case 'sales.roster.v1': return [['在职销售', data.total, 'blue']];
        default: return [];
      }
    }

    const brainDepartment = id => id === 'sales' ? '销售' : id === 'directives' ? '交办' : id;
    const brainCount = n => Number.isFinite(n) ? n : '—';
    function customerTable({ totalMatched, returnedCount, truncated, items = [] }) {
      const uploads = { uploaded:'已上传', unuploaded:'未上传', waived:'已豁免', timePending:'时间待核' };
      const uploadTones = { uploaded:'green', unuploaded:'orange', waived:'teal', timePending:'blue' };
      const stageTones = { new:'blue', contacting:'teal', proposal:'indigo', appointed:'blue', won:'green' };
      const pill = (label, tone) => h('span', { className:'bb-pill', 'data-tone':tone }, label);
      const stages = { new:'新客 · 待上传', contacting:'沟通中', proposal:'方案中', appointed:'已预约',
        won:'已成交', sleeping:'休眠', lost:'流失' };
      return h(Fragment, null,
        h('p', { className:'bb-brain-note' }, '匹配 ' + brainCount(totalMatched) + ' 户 · 返回 ' + brainCount(returnedCount) + ' 户',
          truncated && ' · 结果已截断，请缩小查询范围'),
        items.length > 0 && h('table', { className:'bb-brain-table' },
          h('thead', null, h('tr', null, ...['客户','评级','负责人','状态'].map(title => h('th', { key:title, scope:'col' }, title)))),
          h('tbody', null, ...items.map(row => h('tr', { key:row.customerId },
            h('td', null, h('strong', null, row.displayName), row.organization && h('small', null, row.organization)),
            h('td', null, h('span', { className:'bb-pill', 'data-grade':row.grade },
              row.grade === 'pending' ? '待评' : row.grade || '—')),
            h('td', null, row.ownerName || '—'),
            h('td', null, h('div', { className:'bb-brain-row' },
              stages[row.stage] && pill(stages[row.stage], stageTones[row.stage]),
              pill(uploads[row.uploadStatus] || '上传未知', uploadTones[row.uploadStatus]),
              row.overdue && pill('逾期', 'red'),
              row.fullDnd ? pill('勿扰', 'red') : row.contactRestricted && pill('联系受限', 'red'))))))));
    }

    function directiveTable({ totalMatched, returnedCount, truncated, items = [] }) {
      return h(Fragment, null,
        h('p', { className:'bb-brain-note' }, '匹配 ' + brainCount(totalMatched) + ' 项 · 返回 ' + brainCount(returnedCount) + ' 项',
          truncated && ' · 仅展示最近更新的部分交办'),
        items.length > 0 && h('table', { className:'bb-brain-table' },
          h('thead', null, h('tr', null, ...['交办','执行人','进度','回执'].map(label => h('th', { key:label, scope:'col' }, label)))),
          h('tbody', null, ...items.map(row => h('tr', { key:row.id },
            h('td', null, row.title, row.contextLabel && h('small', null, row.contextLabel)),
            h('td', null, row.assigneeName || '—'),
            h('td', null, h('span', { className:'bb-pill', 'data-status':row.status }, directiveStates[row.status] || '—'),
              row.overdue && h('span', { className:'bb-pill', 'data-tone':'red' }, '已逾期')),
            h('td', null, row.receiptText ? h('div', { className:'bb-directive-receipt' }, row.receiptText) : '—'))))));
    }

    function brainCard({ toolId, data, title, status }, key) {
      const c = toolId === 'sales.cohort.v1' && data.companyCohort;
      const period = data.companyCohort?.date || (data.from && (data.from === data.to ? data.from : data.from + ' 至 ' + data.to));
      return h('section', { className:'bb-brain-card', key:'c-' + key },
        h('h4', null, h('span', { className:'bb-dot', 'data-tone':toolId === 'directives.status.v1' ? 'indigo' : 'blue' }),
          title, period && ' · ' + period, status === 'partial' && ' · 部分数据可用'),
        c && cohortStack(c),
        toolId === 'sales.customers.search.v1' ? customerTable(data)
          : h('dl', null, ...brainMetrics(toolId, data).map(([label, value, tone]) =>
            h('div', { key:label, 'data-tone':tone }, h('dt', null, label), h('dd', { className:'bb-num' }, brainCount(value))))),
        Number.isFinite(c?.waived) && c.waived > 0 && h('span', { className:'bb-pill', 'data-tone':'teal' },
          '本次无需上传 ' + c.waived + ' 位'),
        toolId === 'directives.status.v1' && directiveTable(data));
    }

    // Only accept the exact paired routes produced by resolveDrilldown.
    function brainLink(link) {
      if (!link?.label) return false;
      if (link.target === 'sales.customer' && typeof link.ref === 'string' && link.ref.length <= 128 &&
          link.ref && !/[\r\n\t\\]|\.\.|^\/\//.test(link.ref)) {
        const query = '?customer=' + encodeURIComponent(link.ref);
        return link.webHref === '/sales/team' + query && link.harnessHash === '#sales-mine' + query;
      }
      const hash = link.target === 'sales.daily' ? '#sales-reports' : link.target === 'sales.team' ? '#sales-team' : null;
      return hash && link.harnessHash === hash && link.webHref === '/sales/team' + hash;
    }

    function brainAnswer(turn, onNavigate, renderDirective) {
      const { toolTraces = [], cards = [], drilldowns = [], dataAsOf, degraded, draftDirectives = [] } = turn.payload || {};
      const links = drilldowns.filter(brainLink);
      const caveats = [...new Set(cards.flatMap(card => card.caveats || []))];
      const directives = renderDirective ? draftDirectives.map((ref, i) =>
        h(Fragment, { key:'d-' + (ref?.id || ref) + '-' + i }, renderDirective(ref))) : [];
      return h('article', { className:'bb-brain-answer', key:turn.id },
        h('div', { className:'bb-brain-row bb-brain-trace', key:'trace' },
          h(Icon, { name:'plug', size:14 }), draftDirectives.length ? '本轮工具' : toolTraces.length ? '只读工具' : '未调用工具',
          ...toolTraces.map((trace, i) => h('span', { key:i, title:trace.metricVersion, 'data-dept':trace.department },
            trace.department && brainDepartment(trace.department) + ' · ', trace.title)),
          dataAsOf && h('time', { dateTime:dataAsOf }, '数据截至 ' + new Date(dataAsOf).toLocaleString('zh-CN',
            { timeZone:'Asia/Shanghai', hour12:false }) + ' 北京时间')),
        degraded && h('div', { className:'bb-brain-warning', role:'status', key:'warning' }, '降级展示 · 仅显示本轮已核验的只读数据'),
        ...brainText(turn.content || ''),
        ...cards.map(brainCard),
        ...caveats.map(note => h('p', { className:'bb-brain-note', key:'n-' + note }, note)),
        links.length > 0 && h('div', { className:'bb-brain-row bb-brain-links', key:'links' },
          ...links.map(link => h('button', { type:'button', key:link.webHref, className:'bb-btn',
            onClick:() => onNavigate(link) }, h(Icon, { name:'arrowUpRight', size:13 }), link.label))),
        ...directives);
    }

    function brainProgressCard(progress, onCancel) {
      const steps = progress.steps || [];
      const active = steps.find(step => step.status === 'active') || steps.at(-1);
      const toolStep = steps.find(step => step.stage === 'calling_tools' && step.tools?.length);
      const title = progress.pendingSync ? '正在连接大脑并核验权限与业务日…' : (active?.label || '正在处理提问') + '…';
      return h('section', { className:'bb-brain-progress', role:'status', 'aria-live':'polite' },
        h('div', { className:'bb-progress-head' },
          h('strong', null, h('span', { className:'bb-progress-spin', 'aria-hidden':'true' }), title),
          h('span', { className:'bb-pill', 'data-tone':'blue' }, '真实可验证阶段'),
          onCancel && h('button', { type:'button', className:'bb-btn bb-btn-ghost', onClick:onCancel }, '取消本次提问')),
        h('div', { className:'bb-progress-steps' },
          ...steps.map((step, i) => h('div', { key:step.stage, className:'bb-progress-step', 'data-state':step.status },
            step.status === 'done' ? '✓ ' : (i + 1) + '. ', step.label))),
        toolStep && h('div', { className:'bb-progress-tools' },
          ...toolStep.tools.map((tool, i) => h('span', { key:tool.toolId + '-' + i, className:'bb-pill',
            'data-tone':tool.status === 'done' ? 'green' : tool.status === 'failed' ? 'red' : 'blue' },
            tool.department ? brainDepartment(tool.department) + ' · ' : '', tool.title,
            tool.status === 'done' ? ' ✓' : tool.status === 'failed' ? ' 失败' : ' 查询中'))),
        h('div', { className:'bb-progress-meta' },
          h('span', null, '绑定请求标识：' + progress.clientRequestId),
          h('span', null, '零推理草稿 · 零原始参数 · 零未核验数字')));
    }

    function BrainView({ brain, onNavigate, board }) {
      const { chat, meta, progress, voice, start, open, remove, edit, toggle, send, cancelSend } = brain;
      useEffect(() => () => voice?.cancel(), []);
      const { panel, renderDirective, directivesOpen, toggleDirectives, directiveStats } =
        useDirectives(brain, meta?.directivesEnabled === true && !board?.boardSummaryOnly, onNavigate);
      const { list, id, turns, draft, busy, pending, error, expanded } = chat;
      const [removal, setRemoval] = useState(null);
      function askRemoval(row) {
        const text = '确定删除问答「' + row.title + '」及全部消息？删除后无法恢复。';
        // Browser views always use the board dialog. A non-DOM host can supply its own confirmation.
        const { confirm:hostConfirm } = window.document ? {} : window;
        if (hostConfirm) {
          if (hostConfirm(text) === true) remove(row);
          return;
        }
        setRemoval({ row, text });
      }
      const log = useRef(null);
      useEffect(() => {
        if (!log.current) return;
        const last = log.current.lastElementChild;
        log.current.scrollTop = last?.classList.contains('bb-brain-answer') ? last.offsetTop - 16 : log.current.scrollHeight;
      }, [turns, pending]);
      const locked = !!busy;
      const recording = voice?.phase === 'recording';
      const sendLocked = locked || !!voice?.phase;
      const micLabel = recording ? '停止录音' : '语音输入';
      const newButton = h('button', { type:'button', className:'bb-btn bb-brain-new', disabled:locked, onClick:start }, '＋ 新建问答');
      return h('div', { className:'bb-brain' + (panel ? ' bb-with-directives' : ''), 'data-directives-open':directivesOpen },
        h('div', { className:'bb-brain-mobile' },
          h('button', { type:'button', className:'bb-btn', 'aria-expanded':expanded, onClick:toggle },
            expanded ? '收起问答' : '最近问答', h(Icon, { name:'chevronRight', size:14 })), newButton),
        h('aside', { className:'bb-brain-side', 'data-expanded':expanded },
          newButton,
          h('h3', null, '最近问答'),
          h('div', { className:'bb-brain-history' },
            !list.length && h('span', { className:'bb-brain-note' }, '暂无历史问答'),
            ...list.map(row => h('div', { key:row.id, 'data-active':id === row.id },
              h('button', { type:'button', title:row.title, 'aria-current':id === row.id, disabled:locked, onClick:() => open(row.id) },
                h('span', null, row.title),
                h('small', null, new Date(row.updatedAt).toLocaleDateString('zh-CN', { timeZone:'Asia/Shanghai' }),
                  ' · ', Math.floor(row.turnCount / 2), ' 轮')),
              h('button', { type:'button', title:'删除问答', 'aria-label':'删除问答 ' + row.title,
                disabled:locked, onClick:() => askRemoval(row) }, h(Icon, { name:'x', size:15 }))))),
          h('div', { className:'bb-brain-sockets' },
            h('strong', null, h(Icon, { name:'plug', size:14 }), '已挂载大脑插座'),
            h('div', null, (meta.departments || []).map(brainDepartment).join('、') || '暂无部门',
              h('span', null, (meta.tools || []).length, panel ? ' 个工具' : ' 个只读工具')))),
        h('section', { className:'bb-brain-main', 'aria-label':'AI 公司大脑' },
          h('header', null, h('strong', null, 'AI 公司大脑'), h('span', { className:'bb-brain-note' },
            panel ? '经营问答 · 交办需确认下发' : '经营问答 · 只读查询'),
            panel && h('button', { type:'button', className:'bb-btn bb-directives-btn',
              'aria-expanded':directivesOpen, onClick:toggleDirectives },
              h(Icon, { name:'checklist', size:16 }), directivesOpen ? '收起交办栏' : '我下发的交办',
              directivePills(directiveStats))),
          h('div', { className:'bb-brain-prompts' },
            ...(meta.quickPrompts || []).map(prompt => h('button', { key:prompt, type:'button', disabled:sendLocked,
              className:'bb-btn', onClick:() => send(prompt) }, prompt))),
          h('div', { className:'bb-brain-log', role:'log', ref:log },
            !turns.length && !busy && h('div', { className:'bb-brain-empty' }, h(Icon, { name:'sales', size:28 }),
              h('h2', null, '想了解哪项经营数据？'),
              h('p', null, '选择上方问题，或输入时间范围、指标和客户条件。')),
            ...turns.map(turn => turn.role === 'user'
              ? h('div', { className:'bb-brain-user', key:turn.id }, turn.content)
              : brainAnswer(turn, onNavigate, renderDirective)),
            pending && h('div', { className:'bb-brain-user' }, pending),
            busy === '发送中' && progress && meta?.turnProgressEnabled === true
              ? brainProgressCard(progress, cancelSend)
              : busy && h('div', { className:'bb-brain-note', role:'status' }, busy + '…')),
          error && h('div', { className:'bb-brain-warning', role:'alert' }, error),
          voice?.phase && h('div', { className:'bb-brain-voice', 'data-recording':recording },
            h('span', { role:'status' }, recording ? '录音中' : voice.phase === 'starting' ? '正在打开麦克风…' : '语音识别中…'),
            recording && h('span', { className:'bb-num' }, '00:' + String(voice.seconds).padStart(2,'0') + ' / 60s'),
            h('button', { type:'button', className:'bb-btn bb-btn-ghost', onClick:voice.cancel }, '取消')),
          h('form', { className:'bb-brain-compose', onSubmit:event => { event.preventDefault(); send(draft); } },
            h('textarea', { ref:voice?.input, rows:2, maxLength:1000, value:draft, disabled:locked, 'aria-label':'经营问题',
              placeholder:'输入经营问题，回车发送，Shift + 回车换行',
              onChange:event => edit(event.target.value),
              onKeyDown:event => {
                if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent?.isComposing || event.keyCode === 229) return;
                event.preventDefault();
                send(draft);
              } }),
            meta.voiceInputEnabled === true && h('button', { type:'button', className:'bb-btn bb-brain-mic',
              'aria-label':micLabel, title:micLabel, 'data-recording':recording,
              disabled:locked || (!!voice.phase && !recording), onClick:recording ? voice.stop : voice.begin },
              h(Icon, { name:recording ? 'stop' : 'mic', size:19 })),
            h('button', { type:'submit', className:'bb-btn', disabled:sendLocked || !draft.trim() },
              pending ? '发送中…' : '发送'))), panel,
        removal && h(BoardConfirm, { text:removal.text, onCancel:() => setRemoval(null),
          onConfirm:() => { setRemoval(null); remove(removal.row); } }));
    }

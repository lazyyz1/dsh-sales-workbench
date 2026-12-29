    // 画像里还空着、适合自然问客户的项目；待办和约定类空着不算缺口。
    const coachAskableFields = new Set(['role', 'company', 'region', 'business', 'scale', 'annualRevenue',
      'needs', 'focus', 'concerns', 'budget', 'decision', 'competitor', 'contact']);
    const coachGapQuestion = label => '请结合现有画像，用自然不生硬的方式向客户了解「' + label + '」，不要像查户口';

    // 推荐问题先看这位客户：他本人提过、还没答复的顾虑，再到最影响推进的空缺；其余用服务端给的通用场景补足。
    function coachProfileQuestions(profile) {
      if (!profile?.groups) return [];
      const { groups, missing } = profilePartitionGroups(profile.groups);
      const list = [];
      const concern = groups.flatMap(group => group.fields).find(field => field.key === 'concerns')?.entries
        .find(entry => entry.kind === 'confirmed' && !entry.legacy && entry.item?.actor === '客户' && entry.item?.answered !== true && entry.value);
      if (concern) {
        const text = Array.from(String(concern.value)).slice(0, 40).join('');
        list.push({ id: 'profile:concern', label: '他担心「' + text + '」，怎么回？', why: '他提过的顾虑', local: true,
          question: '客户的顾虑是「' + text + '」，怎么回应比较自然？帮我拟一条回复。' });
      }
      for (const key of ['decision', 'budget', 'needs', 'scale']) {
        const gap = missing.find(item => item.key === key);
        if (gap && list.length < 3) {
          list.push({ id: 'profile:' + key, label: '怎么自然地问到' + gap.label + '？', why: gap.label + '还不知道', local: true,
            question: coachGapQuestion(gap.label) });
        }
      }
      return list;
    }

    // 军师页右侧画像栏：与档案页同一份四组画像，一次看一组；待核信息集中在顶部逐条处理。
    function CoachProfileRail({ id, card, detail, profileState, editable = false, askDisabled = false, onAsk = null, onOpenCustomer, onLocate, onClose }) {
      const [tab, setTab] = useState('');
      const [editing, setEditing] = useState('');
      const [draftVal, setDraftVal] = useState('');
      const [reviewOpen, setReviewOpen] = useState(false);
      const [reviewAt, setReviewAt] = useState('');
      const [withMinor, setWithMinor] = useState(false);
      const [expanded, setExpanded] = useState({});
      const [info, setInfo] = useState('');
      const profile = profileState?.profile || null;
      const readOnly = profileIsReadOnly({ detail, profile, canEdit: editable });
      const allowPortraitEdit = !readOnly && profileCanEditPortrait({ detail, profile, canEdit: editable });
      const { saving, notice, setNotice, mutatePortraitField, reviewCandidate } = useCustomerFactsActions({
        id, profile, readOnly, allowPortraitEdit,
        onRefresh: profileState?.refresh,
        onProfileUpdated: profileState?.setProfile,
        onPortraitSaved: () => { setEditing(''); setDraftVal(''); },
      });

      const canLocate = item => Boolean(item && (item.origin || item.evidenceId || item.location) && onLocate);
      // Original evidence is read inline using the customer profile route.

      function factsBody() {
        const { groups, missing } = profilePartitionGroups(profile.groups);
        // 只有待核内容或无权查看的，不算已了解
        const knownCount = groups.flatMap(item => item.fields).filter(field => !field.restricted && field.entries.some(entry => ['confirmed', 'manual'].includes(entry.kind))).length;
        const gaps = missing.filter(item => coachAskableFields.has(item.key));
        const tabs = [...profileGroupOrder, ...groups.filter(group => !profileGroupOrder.some(([key]) => key === group.key)).map(group => [group.key, group.title])];
        const current = tabs.some(([key]) => key === tab) ? tab
          : ['obstacles', 'needs', 'identity', 'followup'].find(key => groups.some(group => group.key === key)) || 'identity';
        const group = groups.find(item => item.key === current);
        const groupGaps = gaps.filter(item => item.groupKey === current);

        const pending = readOnly ? [] : groups.flatMap(item => item.fields.flatMap(field => field.entries
          .filter(entry => entry.kind === 'candidate' && entry.item?.id && !entry.item.tentative)
          .map(entry => ({ entry, field, minor: entry.item.minor === true }))));
        pending.sort((a,b)=>(a.entry.item.priority??99)-(b.entry.item.priority??99));
        const focus = pending.filter(row => !row.minor);
        const minorCount = pending.length - focus.length;
        const queue = withMinor || !focus.length ? pending : focus;
        const at = Math.max(0, queue.findIndex(row => row.entry.id === reviewAt));
        const row = queue[at];
        const decide = decision => {
          // 处理完留在下一条，并把页签带到这条信息所在的组
          setReviewAt(queue[at + 1]?.entry.id || '');
          if (decision === 'accept') setTab(row.field.groupKey);
          void reviewCandidate(row.entry.item, decision);
        };

        const hint = profile.grade?.reviewHint;
        const prog = profileProgressSummary(profile.progress);
        const changes = profileChangeList(profile.changes, profile.groups);
        const infos = [
          changes.length > 0 && ['changes', changes.length + ' 处变化', changes.map(item => item.text)],
          (prog.organizeText || prog.failedText) && ['progress', prog.failedText || prog.organizeText, [prog.organizeText, prog.failedText].filter(Boolean)],
        ].filter(Boolean);
        const openInfo = infos.find(([key]) => key === info);
        let quoted = false;

        const editForm = field => h('form', {
          className: 'cx-rail-edit',
          onSubmit: event => {
            event.preventDefault();
            const cleaned = draftVal.trim();
            if (!cleaned) { setNotice({ error: true, text: '内容不能为空；要用回 AI 整理的内容请点「还原」。' }); return; }
            void mutatePortraitField(field.portraitKey, { value: cleaned }, field.label + '已保存');
          },
        },
        h('input', { type: 'text', value: draftVal, maxLength: 60, autoFocus: true, disabled: saving, 'aria-label': '编辑' + field.label,
          onChange: event => setDraftVal(event.target.value) }),
        h('div', { className: 'row' },
          visButton('保存', undefined, 'primary', null, { type: 'submit', disabled: saving }),
          visButton('取消', () => { setEditing(''); setNotice(null); }, 'plain', null, { disabled: saving })));

        const factRow = field => {
          if (field.restricted) return h('div', { key: field.key, className: 'cx-fact' }, h('dt', null, field.label), h('dd', { className: 'quiet' }, '仅负责人和老板可见'));
          const known = field.entries.filter(entry => entry.kind !== 'candidate' || entry.item?.tentative);
          const waiting = field.entries.length - known.length;
          const shown = expanded[field.key] ? known : known.slice(0, 2);
          return h('div', { key: field.key, className: 'cx-fact' },
            h('dt', null, field.label),
            h('dd', null,
              editing === field.key ? editForm(field) : shown.map((entry, index) => {
                const item = entry.item;
                const tags = [entry.kind === 'manual' && '人工', entry.kind==='confirmed' && !entry.legacy && entry.badge, item?.tentative && '待证实', entry.kind === 'withdrawn' && '已失效', entry.legacy && '旧画像',
                  item?.actor && item.actor !== '客户' && item.actor, item?.answered === true && '已答复',
                  entry.mentions > 1 && '提到 ' + entry.mentions + ' 次'].filter(Boolean);
                const quote = !quoted && entry.kind === 'confirmed' && !entry.legacy && item?.actor === '客户' && item.excerpt && item.excerpt !== entry.value && canLocate(item);
                if (quote) quoted = true;
                return h('div', { key: entry.id, className: 'cx-fact-entry' },
                  h('div', { className: 'cx-fact-line' },
                    h('span', { className: 'cx-fact-val', 'data-dim': entry.legacy || entry.kind === 'withdrawn' || undefined }, entry.value || '—'),
                    ...tags.map(text => h('small', { key: text }, text)),
                    h('span', { className: 'cx-fact-ops' },
                      item?.evidenceId && !quote && h(ProfileOriginal,{profile,item,label:'原文',key:item.evidenceId}),
                      !readOnly && h(FactCorrection,{item,busy:saving,review:reviewCandidate}),
                      index === 0 && allowPortraitEdit && field.portraitKey && visButton('改', () => {
                        setEditing(field.key); setDraftVal(field.field.value || ''); setNotice(null);
                      }, 'txt', null, { disabled: saving, 'aria-label': '编辑' + field.label }),
                      entry.kind === 'manual' && allowPortraitEdit && field.portraitKey && visButton('还原', () => void mutatePortraitField(field.portraitKey, { restore: true }, field.label + '已恢复为 AI 整理的内容'),
                        'txt', null, { disabled: saving, 'aria-label': '还原' + field.label }))),
                  quote && h(ProfileOriginal,{profile,item,label:item.excerpt,quote:true}));
              }),
              editing !== field.key && known.length > 2 && visButton(expanded[field.key] ? '收起' : '再看 ' + (known.length - 2) + ' 条',
                () => setExpanded(cur => ({ ...cur, [field.key]: !cur[field.key] })), 'txt', null, { 'aria-expanded': Boolean(expanded[field.key]) }),
              editing !== field.key && waiting > 0 && (readOnly
                ? h('small', null, waiting + ' 条待核')
                : visButton(waiting + ' 条待核', () => {
                  const first = field.entries.find(entry => entry.kind === 'candidate' && !entry.item?.tentative);
                  if (first?.item?.minor) setWithMinor(true);
                  setReviewAt(first?.id || '');
                  setReviewOpen(true);
                }, 'txt cx-wait', null, { 'aria-label': '核对' + field.label }))));
        };

        return h(Fragment, null,
          h('div', { className: 'cx-rail-scroll' },
            hint && h('div', { className: 'cx-rail-note' },
              h('span', null, h('strong', null, hint.label || '建议复核'), hint.reason && ' ' + hint.reason),
              hint.evidenceId && h(ProfileOriginal,{profile,item:hint})),
            pending.length > 0 && !reviewOpen && h('button', { type: 'button', className: 'cx-rail-note', 'aria-expanded': false, onClick: () => setReviewOpen(true) },
              h('span', null, focus.length ? focus.length + ' 条信息等你核对' : '还有 ' + minorCount + ' 条次要信息待核'), h('strong', null, '核对')),
            reviewOpen && row && h('section', { className: 'cx-review', 'aria-label': '核对信息' },
              h('div', { className: 'line' },
                h('small', null, '核对 ' + (at + 1) + ' / ' + queue.length),
                h('div', { className: 'row' },
                  queue.length > 1 && visButton('下一条', () => setReviewAt(queue[(at + 1) % queue.length].entry.id), 'txt', null, { disabled: saving }),
                  visButton('收起', () => { setReviewOpen(false); setWithMinor(false); }, 'txt'))),
              h('p', null, h('span', { className: 'quiet' }, row.field.label + '：'), h('strong', null, row.entry.value || '—')),
              row.entry.item.evidenceId && h(ProfileOriginal,{profile,item:row.entry.item,label:row.entry.item.excerpt||'看原文',quote:true}),
              h(FactCorrection,{item:row.entry.item,busy:saving,review:reviewCandidate}),
              h('small', null, [row.entry.item.actor || '说话人待核对', profileOriginLabel(row.entry.item.origin),
                row.entry.mentions > 1 && '提到 ' + row.entry.mentions + ' 次，一起处理'].filter(Boolean).join(' · ')),
              row.entry.item.actor !== '客户' && h('small', null, '点「对」只进画像，不作评级依据。'),
              h('div', { className: 'line' },
                !withMinor && focus.length > 0 && minorCount > 0 ? visButton('还有 ' + minorCount + ' 条', () => setWithMinor(true), 'txt') : h('span', null),
                h('div', { className: 'row' },
                  visButton('不对', () => decide('reject'), '', null, { disabled: saving }),
                  visButton('对', () => decide('accept'), 'primary', null, { disabled: saving })))),
            notice && h('div', { className: 'cx-rail-msg', role: notice.error ? 'alert' : 'status', 'data-error': notice.error || undefined },
              h('span', null, notice.text), notice.retry && visButton('重试', notice.retry, 'txt', null, { disabled: saving })),
            h('div', { className: 'cx-rail-tabs', role: 'tablist', 'aria-label': '画像分组' },
              ...tabs.map(([key, title]) => h('button', { key, type: 'button', role: 'tab', 'aria-selected': key === current,
                onClick: () => { setTab(key); setEditing(''); } }, title))),
            h('dl', { className: 'cx-facts', role: 'tabpanel' },
              ...(group?.fields || []).map(factRow),
              !group && h('p', { className: 'quiet' }, '还没有这方面的信息。'),
              groupGaps.length > 0 && h('div', { className: 'cx-fact' },
                h('dt', null, '还不知道'),
                h('dd', { className: 'cx-gaps' }, ...groupGaps.map(item => onAsk
                  ? h('button', { key: item.key, type: 'button', disabled: askDisabled, title: '让军师给个自然的问法', onClick: () => onAsk(item.label) }, item.label)
                  : h('span', { key: item.key, className: 'quiet' }, item.label)))))),
          h('footer', { className: 'cx-rail-foot' },
            h('div', { className: 'line' },
              h('small', null, '已了解 ' + knownCount + ' 项' + (gaps.length ? '，还差 ' + gaps.length + ' 项' : '')),
              h('div', { className: 'row' }, ...infos.map(([key, label]) => visButton(label, () => setInfo(cur => cur === key ? '' : key), 'txt', null, { key, 'aria-expanded': info === key })))),
            openInfo && h('ul', null, ...openInfo[2].map((text, index) => h('li', { key: index }, text)))));
      }

      const summary = String(detail?.portraitSummary || '').trim();
      return h('aside', { id: 'coach-profile-rail', className: 'cx-rail', 'aria-label': '客户画像',
        onKeyDown: event => { if (event.key === 'Escape' && editing) { event.stopPropagation(); setEditing(''); } } },
      h('header', { className: 'cx-rail-head' },
        h('div', { className: 'row' },
          h('h2', { className: 'cut', title: visTitle(card) }, visTitle(card)),
          visGrade(card),
          visButton('看档案', onOpenCustomer, 'txt push'),
          visTool('x', '收起画像', onClose, 'plain')),
        summary && h('p', null, summary)),
      profileState?.mode === 'facts' && profile?.groups ? factsBody()
        : h('div', { className: 'cx-rail-scroll' },
          profileState?.mode === 'legacy' ? h(CrmPortraitGrid, { id, editable: allowPortraitEdit, onAskGap: onAsk && !askDisabled ? onAsk : null })
            : profileState?.mode === 'error' ? h('div', { className: 'cx-rail-msg', role: 'alert', 'data-error': true },
              h('span', null, profileState.error?.message || '客户画像加载失败，请重试。'), visButton('重试', () => profileState.refresh?.(), 'txt'))
              : h('p', { className: 'quiet', role: 'status' }, '正在读取客户画像…')));
    }

    function CoachCustomerChip({ name, warn = false, onSwap, onRemove }) {
      return h('span', { className: 'cx-customer-actions' },
        visButton(warn ? '切换其他客户' : '切换客户 · ' + name, onSwap, 'plain', 'chevron-down'),
        warn && visButton('切到「业务知识库问答」', onRemove, 'plain cx-kb-link', null,
          { 'aria-label': '移除客户，开始新对话' }),
        !warn && onRemove && visButton('查业务', onRemove, 'txt cx-kb-link'));
    }

    function CoachRecentCustomers({ onPick, onRevoked }) {
      const [items, setItems] = useState(null);
      useEffect(() => {
        const ctrl = new AbortController();
        v2Request('/customers?scope=mine&planBucket=all&archived=1&sort=recentTouch&limit=12', { signal: ctrl.signal })
          .then(res => {
            if (ctrl.signal.aborted) return;
            setItems((res.items || []).filter(item => item.id && !item.readOnly && item.canEdit !== false &&
              !item.contactRestricted && item.access?.actions?.coach !== false && !item.planRestriction).slice(0, 4));
          })
          .catch(failure => {
            if (ctrl.signal.aborted) return;
            if (v2Revocation(failure.code) === 'session') onRevoked(failure.message || '会话失效，请重新登录。');
          });
        return () => ctrl.abort();
      }, []);
      if (!items?.length) return null;
      return h('div', { className: 'cx-recent' }, h('small', null, '最近跟进'),
        ...items.map(item => h('button', { type: 'button', key: item.id, onClick: () => onPick(item) },
          h('strong', { className: 'cut' }, visTitle(item)), visGrade(item))));
    }

    function coachSafeUrl(url) {
      if (typeof url !== 'string') return null;
      const trimmed = url.trim();
      const https = httpsLink(trimmed);
      if (https) return https;
      try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' && !parsed.username && !parsed.password ? parsed.href : null;
      } catch { return null; }
    }

    function coachSanitizeStreamingLine(line) {
      let s = String(line || '');
      // 隐藏半截未闭合链接的 URL 片段：[文字](https://...
      s = s.replace(/\[([^\]\n]+)\]\([^)\n]*$/, '$1');
      // 处理流式半截反引号
      const ticks = (s.match(/`/g) || []).length;
      if (ticks % 2 === 1) {
        if (s.endsWith('`')) s = s.slice(0, -1);
        else s = s + '`';
      }
      // 处理流式半截加粗 ** 或 __
      const bolds = (s.match(/\*\*/g) || []).length;
      if (bolds % 2 === 1) {
        if (s.endsWith('**')) s = s.slice(0, -2);
        else s = s.replace(/\*$/, '') + '**';
      } else {
        const withoutBolds = s.replace(/\*\*/g, '');
        if ((withoutBolds.match(/\*/g) || []).length % 2 === 1 && s.endsWith('*')) {
          s = s.slice(0, -1);
        }
      }
      const underBolds = (s.match(/__/g) || []).length;
      if (underBolds % 2 === 1) {
        if (s.endsWith('__')) s = s.slice(0, -2);
        else s = s.replace(/_$/, '') + '__';
      }
      return s;
    }

    function coachRenderInline(raw, { streaming = false } = {}) {
      const text = streaming ? coachSanitizeStreamingLine(raw) : String(raw || '');
      const pattern = /`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|\*\*\*([^*\n]+)\*\*\*|\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*|__([^_\n]+)__|~~([^~\n]+)~~|(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g;
      const out = [];
      let last = 0;
      let key = 0;
      let match;
      while ((match = pattern.exec(text)) !== null) {
        if (match.index > last) out.push(text.slice(last, match.index));
        if (match[1] !== undefined) {
          out.push(h('code', { key: 'c' + (key++), className: 'cx-md-code' }, match[1]));
        } else if (match[2] !== undefined) {
          const safe = coachSafeUrl(match[3]);
          const labelNodes = coachRenderInline(match[2], { streaming: false });
          if (safe) {
            out.push(h('a', {
              key: 'a' + (key++),
              href: safe,
              target: '_blank',
              rel: 'noopener noreferrer',
              className: 'cx-md-link',
            }, ...labelNodes));
          } else {
            out.push(...labelNodes);
          }
        } else if (match[4] !== undefined) {
          out.push(h('strong', { key: 'bi' + (key++) }, h('em', null, ...coachRenderInline(match[4], { streaming: false }))));
        } else if (match[5] !== undefined || match[6] !== undefined) {
          const inner = match[5] !== undefined ? match[5] : match[6];
          out.push(h('strong', { key: 'b' + (key++) }, ...coachRenderInline(inner, { streaming: false })));
        } else if (match[7] !== undefined) {
          out.push(h('del', { key: 'd' + (key++) }, ...coachRenderInline(match[7], { streaming: false })));
        } else if (match[8] !== undefined) {
          out.push(h('em', { key: 'i' + (key++) }, ...coachRenderInline(match[8], { streaming: false })));
        }
        last = pattern.lastIndex;
      }
      if (last < text.length) out.push(text.slice(last));
      return out.length ? out : [text];
    }

    function coachCleanInlinePlain(raw) {
      let s = String(raw || '');
      s = s.replace(/`([^`\n]+)`/g, '$1');
      s = s.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, '$1');
      for (let i = 0; i < 2; i += 1) {
        s = s.replace(/\*\*\*([^*\n]+)\*\*\*/g, '$1');
        s = s.replace(/\*\*([^*\n]+(?:\*(?!\*)[^*\n]*)*)\*\*/g, '$1');
        s = s.replace(/__([^_\n]+)__/g, '$1');
        s = s.replace(/~~([^~\n]+)~~/g, '$1');
      }
      s = s.replace(/(?<!\*)\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\*)/g, '$1');
      s = s.replace(/\*\*/g, '');
      return s;
    }

    const coachTableSepRe = /^\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?$|^\|?\s*:?-{2,}:?\s*\|$/;
    const coachPartialTableSepRe = /^\|?\s*[:\-|\s]+$/;
    const coachOlRe = /^\s*(\d+)(?:[.)]\s+|、\s*(?!\d))(.+)$/;
    const coachSplitTableRow = line => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => cell.trim());
    const coachIsPipeRow = line => line.includes('|') && line.trim().replace(/\|/g, '').trim().length > 0;

    function coachParseMarkdownBlocks(rawText, { streaming = false } = {}) {
      const normalized = String(rawText || '').replace(/\r\n?/g, '\n');
      const lines = normalized.split('\n');
      const blocks = [];
      let i = 0;

      const isBlockBoundary = idx => {
        const line = lines[idx];
        const trimmed = line.trim();
        if (!trimmed) return true;
        if (/^```/.test(trimmed)) return true;
        if (/^#{1,6}\s+/.test(trimmed)) return true;
        if (streaming && idx === lines.length - 1 && /^(?:#{1,6}|[-*]{1,2}|`{1,2}|>|\d+[.、)])\s*$/.test(trimmed)) return true;
        if (/^\s*[-*•]\s+/.test(line)) return true;
        if (coachOlRe.test(line)) return true;
        if (/^\s*>\s?/.test(line)) return true;
        if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) return true;
        if (coachIsPipeRow(line) && idx + 1 < lines.length &&
            (coachTableSepRe.test(lines[idx + 1].trim()) ||
              (streaming && idx + 1 === lines.length - 1 && coachPartialTableSepRe.test(lines[idx + 1].trim()) &&
                (/^\|/.test(lines[idx + 1].trim()) || lines[idx + 1].includes('-'))))) {
          return true;
        }
        return false;
      };

      while (i < lines.length) {
        const line = lines[i];
        const trimmed = line.trim();
        const isLast = i === lines.length - 1;
        if (!trimmed) { i += 1; continue; }

        // 流式末尾仅输出了半截标记（如 "#"、"-"、"1."、"--"）时先不闪出裸符号
        if (streaming && isLast && /^(?:#{1,6}|[-*]{1,2}|`{1,2}|>|\d+[.、)])\s*$/.test(trimmed)) {
          i += 1;
          continue;
        }

        // 代码块
        if (/^```/.test(trimmed)) {
          const codeLines = [];
          i += 1;
          while (i < lines.length && !/^```/.test(lines[i].trim())) {
            codeLines.push(lines[i]);
            i += 1;
          }
          if (i < lines.length && /^```/.test(lines[i].trim())) i += 1;
          if (codeLines.length) blocks.push({ type: 'code', lines: codeLines });
          continue;
        }

        // GFM 表格（含流式半截分隔行防闪烁）
        if (coachIsPipeRow(line) && i + 1 < lines.length) {
          const nextTrim = lines[i + 1].trim();
          const fullSep = coachTableSepRe.test(nextTrim);
          const partialSep = streaming && i + 1 === lines.length - 1 && coachPartialTableSepRe.test(nextTrim) &&
            (/^\|/.test(nextTrim) || nextTrim.includes('-'));
          if (fullSep || partialSep) {
            const headers = coachSplitTableRow(line);
            const rows = [];
            i += 2;
            while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
              const rowTrim = lines[i].trim();
              if (!coachTableSepRe.test(rowTrim) && !(streaming && i === lines.length - 1 && !coachIsPipeRow(lines[i]))) {
                const cells = coachSplitTableRow(lines[i]);
                while (cells.length < headers.length) cells.push('');
                rows.push(cells.slice(0, headers.length));
              }
              i += 1;
            }
            blocks.push({ type: 'table', headers, rows, isLast: i >= lines.length });
            continue;
          }
        }

        // 小标题
        const headingMatch = /^(#{1,6})\s+(.+)$/.exec(trimmed);
        if (headingMatch) {
          const headingText = headingMatch[2].trim().replace(/\s+#+\s*$/, '');
          if (headingText) blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingText, isLast });
          i += 1;
          continue;
        }

        // 分割线
        if (/^\s*(?:---+|\*\*\*+)\s*$/.test(line)) {
          blocks.push({ type: 'hr' });
          i += 1;
          continue;
        }

        // 引用块
        if (/^\s*>\s?/.test(line)) {
          const quoteLines = [];
          while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
            quoteLines.push(lines[i].replace(/^\s*>\s?/, ''));
            i += 1;
          }
          blocks.push({ type: 'blockquote', lines: quoteLines, isLast: i >= lines.length });
          continue;
        }

        // 无序列表
        if (/^\s*[-*•]\s+/.test(line)) {
          const items = [];
          while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
            items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
            i += 1;
          }
          blocks.push({ type: 'ul', items, isLast: i >= lines.length });
          continue;
        }

        // 有序列表（支持 1. / 1) / 1、）
        const olFirst = coachOlRe.exec(line);
        if (olFirst) {
          const start = Number(olFirst[1]) || 1;
          const items = [];
          while (i < lines.length) {
            const m = coachOlRe.exec(lines[i]);
            if (!m) break;
            items.push(m[2]);
            i += 1;
          }
          blocks.push({ type: 'ol', start, items, isLast: i >= lines.length });
          continue;
        }

        // 普通段落
        const paraLines = [];
        while (i < lines.length && !isBlockBoundary(i)) {
          paraLines.push(lines[i]);
          i += 1;
        }
        if (paraLines.length) {
          blocks.push({ type: 'paragraph', lines: paraLines, isLast: i >= lines.length });
        } else {
          i += 1;
        }
      }
      return blocks;
    }

    function coachRenderMarkdown(rawText, { streaming = false } = {}) {
      const blocks = coachParseMarkdownBlocks(rawText, { streaming });
      // 后面还有内容时，开头的一句短话就是结论，加重显示
      const lead = !streaming && blocks.length > 1 && blocks[0].type === 'paragraph' && blocks[0].lines.length === 1 && v2Length(blocks[0].lines[0]) <= 60 && !/[：:][*_\s]*$/.test(blocks[0].lines[0]);
      return blocks.map((block, bIdx) => {
        if (block.type === 'heading') {
          const tag = block.level <= 2 ? 'h3' : 'h4';
          return h(tag, { key: 'h' + bIdx, className: 'cx-md-h cx-md-h' + Math.min(block.level, 4) },
            ...coachRenderInline(block.text, { streaming: streaming && block.isLast }));
        }
        if (block.type === 'code') {
          return h('pre', { key: 'pre' + bIdx, className: 'cx-md-pre' },
            h('code', null, block.lines.join('\n')));
        }
        if (block.type === 'hr') {
          return h('hr', { key: 'hr' + bIdx, className: 'cx-md-hr' });
        }
        if (block.type === 'blockquote') {
          return h('blockquote', { key: 'q' + bIdx, className: 'cx-md-quote' },
            ...block.lines.flatMap((line, lIdx) => [
              lIdx > 0 && h('br', { key: 'br' + lIdx }),
              ...coachRenderInline(line, { streaming: streaming && block.isLast && lIdx === block.lines.length - 1 }),
            ].filter(Boolean)));
        }
        if (block.type === 'ul') {
          return h('ul', { key: 'ul' + bIdx, className: 'cx-md-ul' },
            ...block.items.map((item, itIdx) => h('li', { key: 'li' + itIdx },
              ...coachRenderInline(item, { streaming: streaming && block.isLast && itIdx === block.items.length - 1 }))));
        }
        if (block.type === 'ol') {
          return h('ol', { key: 'ol' + bIdx, className: 'cx-md-ol', start: block.start !== 1 ? block.start : undefined },
            ...block.items.map((item, itIdx) => h('li', { key: 'li' + itIdx },
              ...coachRenderInline(item, { streaming: streaming && block.isLast && itIdx === block.items.length - 1 }))));
        }
        if (block.type === 'table') {
          return h('div', { key: 'tw' + bIdx, className: 'cx-md-table-wrap' },
            h('table', { className: 'cx-md-table' },
              h('thead', null, h('tr', null, ...block.headers.map((cell, cIdx) =>
                h('th', { key: 'th' + cIdx }, ...coachRenderInline(cell, { streaming: false }))))),
              block.rows.length > 0 && h('tbody', null, ...block.rows.map((row, rIdx) =>
                h('tr', { key: 'tr' + rIdx }, ...row.map((cell, cIdx) =>
                  h('td', { key: 'td' + cIdx }, ...coachRenderInline(cell, {
                    streaming: streaming && block.isLast && rIdx === block.rows.length - 1 && cIdx === row.length - 1,
                  }))))))));
        }
        return h('p', { key: 'p' + bIdx, className: 'cx-md-p' + (lead && bIdx === 0 ? ' cx-md-lead' : '') },
          ...block.lines.flatMap((line, lIdx) => [
            lIdx > 0 && h('br', { key: 'br' + lIdx }),
            ...coachRenderInline(line, { streaming: streaming && block.isLast && lIdx === block.lines.length - 1 }),
          ].filter(Boolean)));
      });
    }

    function coachMarkdownToPlainText(rawText) {
      const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
      const parts = [];
      for (const block of blocks) {
        if (block.type === 'heading') {
          parts.push(coachCleanInlinePlain(block.text));
        } else if (block.type === 'ul') {
          parts.push(block.items.map(item => '• ' + coachCleanInlinePlain(item)).join('\n'));
        } else if (block.type === 'ol') {
          parts.push(block.items.map((item, idx) => (block.start + idx) + '. ' + coachCleanInlinePlain(item)).join('\n'));
        } else if (block.type === 'table') {
          const rows = [block.headers, ...block.rows].map(row => row.map(coachCleanInlinePlain).join(' | '));
          parts.push(rows.join('\n'));
        } else if (block.type === 'code') {
          parts.push(block.lines.join('\n'));
        } else if (block.type === 'blockquote' || block.type === 'paragraph') {
          parts.push(block.lines.map(coachCleanInlinePlain).join('\n'));
        }
      }
      return parts.filter(Boolean).join('\n\n').trim();
    }

    // 回复草稿是发给客户的话：始终保持自然纯文本，不渲染 Markdown，也不残留格式符号
    function coachDraftPlainText(rawText) {
      const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
      const parts = [];
      for (const block of blocks) {
        if (block.type === 'heading') {
          parts.push(coachCleanInlinePlain(block.text));
        } else if (block.type === 'ul') {
          parts.push(block.items.map(coachCleanInlinePlain).join('\n'));
        } else if (block.type === 'ol') {
          parts.push(block.items.map((item, idx) => (block.start + idx) + '. ' + coachCleanInlinePlain(item)).join('\n'));
        } else if (block.type === 'table') {
          const rows = (block.rows.length ? block.rows : [block.headers])
            .map(row => row.map(coachCleanInlinePlain).filter(Boolean).join('：'));
          parts.push(rows.filter(Boolean).join('\n'));
        } else if (block.type === 'code') {
          parts.push(block.lines.join('\n'));
        } else if (block.type === 'blockquote' || block.type === 'paragraph') {
          parts.push(block.lines.map(coachCleanInlinePlain).join('\n'));
        }
      }
      return parts.filter(Boolean).join('\n\n').trim();
    }

    function coachDocKey(url, name) {
      if (url) {
        try {
          const parsed = new URL(url);
          parsed.hash = '';
          return 'url:' + parsed.href;
        } catch {}
      }
      return 'title:' + String(name || '').trim().toLowerCase();
    }

    function coachResolveCitations(knowledge, refs) {
      const byRef = new Map((Array.isArray(knowledge) ? knowledge : []).map(item => [item.ref, item]));
      const rows = [];
      const seenRef = new Set();
      const byDoc = new Map();
      const byNameNoUrl = new Map();
      for (const ref of Array.isArray(refs) ? refs : []) {
        if (seenRef.has(ref)) continue;
        seenRef.add(ref);
        const source = byRef.get(ref);
        if (!source) continue;
        const url = coachSafeUrl(source.url);
        const name = String(source.title || ref).trim() || ref;
        const docKey = coachDocKey(url, name);
        if (byDoc.has(docKey)) continue;
        const nameKey = name.toLowerCase();
        if (url && byNameNoUrl.has(nameKey)) {
          const existing = byNameNoUrl.get(nameKey);
          existing.url = url;
          existing.key = docKey;
          byDoc.set(docKey, existing);
          byNameNoUrl.delete(nameKey);
          continue;
        }
        if (!url && rows.some(item => item.name.toLowerCase() === nameKey)) continue;
        const entry = { key: docKey, ref, name, url };
        byDoc.set(docKey, entry);
        if (!url) byNameNoUrl.set(nameKey, entry);
        rows.push(entry);
      }
      return rows;
    }

    function coachSameCitations(a, b) {
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return false;
      const keys = new Set(b.map(item => item.key));
      return a.every(item => keys.has(item.key));
    }

    function coachIsNoKnowledgeFallback(rawText, plainText, { citationsCount = 0, draftsCount = 0 } = {}) {
      if (citationsCount > 0 || draftsCount > 0) return false;
      const compact = String(plainText || '').trim();
      if (!compact || v2Length(compact) > 140) return false;
      const blocks = coachParseMarkdownBlocks(rawText, { streaming: false });
      if (blocks.some(block => ['heading', 'ul', 'ol', 'table', 'code'].includes(block.type))) return false;
      if (/(?:建议先|可以先|先问|先确认|问客户|给客户|发给客户|约客户|邀约|跟进思路|跟进|推荐话术|回复思路|可以这样回|下一步|破冰|约电话|发案例|话术如下)/.test(compact)) {
        return false;
      }
      const kbNotReady = /(?:知识库.{0,12}(?:尚未就绪|未就绪|还没就绪|暂未就绪|未配置|暂未配置|尚未配置|不可用|暂不可用|不可读|暂不可读|读取失败|加载失败|未接入|为空)|(?:尚未|暂未|还未|还没|未)(?:配置|接入|就绪|启用).{0,6}知识库|(?:无法|暂无法|不能)(?:读取|访问|连接).{0,6}知识库)/;
      const kbNotFound = /(?:没有查到|没查到|未查到|查不到|没有找到|没找到|未找到|找不到|没有检索到|未检索到|没有匹配到|未匹配到|暂无(?:已)?匹配|暂无相关(?:知识|资料|内容|记录|依据)|知识库(?:里|中)?(?:暂无|没有|暂?未收录))/;
      return kbNotReady.test(compact) || kbNotFound.test(compact);
    }

    function CoachCitations({ knowledge, refs, items = null }) {
      const rows = Array.isArray(items) ? items : coachResolveCitations(knowledge, refs);
      if (!rows.length) return null;
      return h('div', { className: 'cx-cites', 'aria-label': '引用来源' },
        h('span', { className: 'cx-cites-label' }, '参考'),
        h('ul', { className: 'cx-cites-list' }, ...rows.map(item => h('li', { key: item.key },
          item.url
            ? h('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', title: '打开知识库原文：' + item.name },
              item.name, visIcon('arrow-up-right', 11))
            : h('span', null, item.name)))));
    }

    function CoachDraftCard({ drafts, knowledge, answerCitations = null, stale = false, canCreatePlan = false, canAnotherDraft = false, onAnotherDraft, onCreatePlan, onViewPlan, planData }) {
      const list = (Array.isArray(drafts) ? drafts : []).filter(item => typeof item?.text === 'string' && coachDraftPlainText(item.text).length > 0);
      const [choice, setChoice] = useState(0);
      const [copyNote, setCopyNote] = useState('');
      const [receipts, setReceipts] = useState({});
      const bodyRef = useRef(null);
      if (!list.length) return null;
      const safeIndex = choice % list.length;
      const selected = list[safeIndex];
      const draftKey = selected.id || String(safeIndex);
      const draftText = coachDraftPlainText(selected.text);
      const savedReceipt = receipts[draftKey] || null;
      const booked = savedReceipt && (planData?.items?.find(item => item.id === savedReceipt.id) || savedReceipt);
      const priceBlocked = coachDraftNeedsPriceCheck(selected) ||
        (draftText !== selected.text && coachDraftNeedsPriceCheck({ ...selected, text: draftText }));
      const warnings = [...new Set([
        ...(Array.isArray(selected.warnings) ? selected.warnings : []),
        ...(Array.isArray(selected.redline) ? selected.redline : []),
      ].map(coachWarningText).filter(Boolean))];
      const draftCitations = coachResolveCitations(knowledge, selected.refs);
      const showDraftCitations = draftCitations.length > 0 && !coachSameCitations(draftCitations, answerCitations);

      return h('article', { className: 'cx-draft', 'data-stale': stale || undefined, 'aria-label': '回复草稿' },
        h('div', { className: 'cx-draft-head' },
          list.length > 1
            ? h('div', { className: 'cx-draft-tabs', role: 'tablist', 'aria-label': '回复说法' },
              ...list.map((item, index) => h('button', { key: item.id || index, type: 'button', role: 'tab', 'aria-selected': index === safeIndex,
                onClick: () => { setCopyNote(''); setChoice(index); } }, item.label || '说法 ' + (index + 1))))
            : h('strong', null, '回复草稿'),
          h('div', { className: 'cx-draft-ops' },
            copyNote && h('small', { role: 'status', className: 'cx-copy-note' }, copyNote),
            stale
              ? h('span', { className: 'pill orange' }, '材料已失效 · 不可复制')
              : priceBlocked
                ? h('span', { className: 'pill orange' }, '待核价 · 暂停复制')
                : visButton('复制', async () => setCopyNote(await copyDraft(draftText, bodyRef.current)), 'cx-draft-copy', 'copy'))),
        warnings.length > 0 && h('div', { className: 'sales-redline-warn cx-draft-warn', role: 'alert' },
          glyph('shield', 13),
          h('span', null, '发送前请核对：' + warnings.join('；'))),
        h('p', { ref: bodyRef, className: 'cx-draft-text' }, draftText),
        showDraftCitations && h(CoachCitations, { items: draftCitations }),
        !stale && (canAnotherDraft || (!priceBlocked && canCreatePlan && !booked)) && h('div', { className: 'cx-draft-foot' },
          !priceBlocked && canCreatePlan && !booked && visButton('转为计划', () => {
            onCreatePlan?.(draftText, created => {
              if (created) setReceipts(cur => ({ ...cur, [draftKey]: created }));
            });
          }, 'txt', 'calendar-plus'),
          canAnotherDraft && visButton('换个角度再写', () => onAnotherDraft?.(), 'txt', 'refresh')),
        booked && h('div', { className: 'cx-saved', role: 'status' },
          h('div', { className: 'line' },
            h('strong', { className: 'row good' }, visIcon('circle-check', 14),
              booked.state === 'cancel' ? '计划已取消' : booked.state === 'done' ? '计划已完成' : '已转为内部计划'),
            onViewPlan && visButton('查看计划', onViewPlan, 'txt', 'arrow-right')),
          h('p', null, booked.title),
          h('small', null, planTime(booked, planData?.serverNow))));
    }

    function CoachQuotes({ quotes, customerId }) {
      if (!quotes.length) return null;
      return h('div', { className: 'cx-quotes', 'aria-label': '客户原话依据' },
        h('span', { className: 'cx-quotes-label' }, '他说过'),
        h('ul', null, ...quotes.map((item, index) => h('li', { key: (item.evidenceId || '') + ':' + index },
          customerId && item.evidenceId
            ? h(ProfileOriginal,{profile:{id:customerId},item,label:'「'+item.text+'」',quote:true})
            : h('span', null, '「' + item.text + '」')))));
    }

    function CoachNextStep({ text, onCreatePlan, onViewPlan, planData }) {
      const [receipt, setReceipt] = useState(null);
      if (!text) return null;
      // 重新打开对话后本地回执已丢，按标题认出已建的计划，避免重复加入。
      const title = text.split(/[。\n]/)[0].trim();
      const booked = receipt
        ? planData?.items?.find(item => item.id === receipt.id) || receipt
        : planData?.items?.find(item => item.title === title && item.state !== 'cancel');
      return h('div', { className: 'cx-next', 'aria-label': '建议的下一步' },
        h('span', { className: 'cx-quotes-label' }, '下一步'),
        h('p', null, text),
        booked
          ? h('span', { className: 'cx-next-done', role: 'status' },
            booked.state === 'cancel' ? '计划已取消' : booked.state === 'done' ? '计划已完成' : '已加入计划',
            onViewPlan && visButton('查看', onViewPlan, 'txt'))
          : onCreatePlan && visButton('加入计划', () => onCreatePlan(text, created => { if (created) setReceipt(created); }), 'txt', 'calendar-plus'));
    }

    function CoachUserBubble({ message }) {
      const pastedChars = Number(message.attachments?.pastedChars) || 0;
      const screenshotCount = Number(message.attachments?.screenshotCount) || 0;
      const hasAttach = pastedChars > 0 || screenshotCount > 0;
      const body = String(message.text || '').trim();
      return h('article', { className: 'cx-msg cx-msg-user', 'aria-label': '我的提问' },
        h('div', { className: 'cx-bubble cx-bubble-user' },
          hasAttach && h('div', { className: 'cx-msg-att' },
            screenshotCount > 0 && h('span', { className: 'pill blue' }, visIcon('photo', 12), '附截图 ' + screenshotCount + ' 批'),
            pastedChars > 0 && h('span', { className: 'pill' }, visIcon('file-description', 12), '附聊天文本 ' + pastedChars + ' 字')),
          body
            ? h('p', { className: 'cx-msg-text' }, message.text)
            : h('p', { className: 'cx-msg-text cx-msg-muted' }, '已发送附带材料')));
    }

    function CoachAssistantBubble({ message, isLatest, liveMediaRevision, customerId, locked, running, planData, onStop, onRetry, onAnotherDraft, onCreatePlan, onViewPlan, onLocate = null }) {
      const bodyRef = useRef(null);
      const [copyNote, setCopyNote] = useState('');
      // 仅以服务端对该消息的 stale 判定作为锁定依据；仅新增材料时最多轻提示，绝不盲锁草稿
      const effectiveStale = message.stale === true;
      const streaming = message.status === 'streaming';
      const failed = message.status === 'error';
      const done = message.status === 'done';
      const hasNewMaterial = Boolean(!effectiveStale && done && customerId &&
        message.mediaRevision != null && liveMediaRevision != null && message.mediaRevision !== liveMediaRevision);
      const answerText = done ? String(message.text || '') : String(message.streamingText || '');
      const plainAnswerText = done ? coachMarkdownToPlainText(answerText) : answerText;
      const answerPriceBlocked = done && (
        coachDraftNeedsPriceCheck({ text: answerText, priceVerification: message.priceVerification }) ||
        (plainAnswerText !== answerText && coachDraftNeedsPriceCheck({ text: plainAnswerText, priceVerification: message.priceVerification }))
      );
      const stageText = coachStageLabels[message.stage] || '正在思考…';
      const validDrafts = done ? (Array.isArray(message.drafts) ? message.drafts : []).filter(d => typeof d?.text === 'string' && coachDraftPlainText(d.text).length > 0) : [];
      const answerCitations = done ? coachResolveCitations(message.knowledge, message.refs) : [];
      const isOfficialDirect = done && !effectiveStale && !answerPriceBlocked && coachIsOfficialDirect(message);
      const knowledgeNote = done && message.knowledgeStatus && message.knowledgeStatus !== 'matched'
        ? (message.knowledgeStatus === 'partial'
          ? '仅参考了部分知识库资料，请核对后使用。'
          : coachIsNoKnowledgeFallback(answerText, plainAnswerText, { citationsCount: answerCitations.length, draftsCount: validDrafts.length })
            ? ''
            : '暂无已匹配的知识库依据，请核对后使用。')
        : '';

      return h('article', { className: 'cx-msg cx-msg-ai', 'aria-label': '军师回答' },
        h('div', { className: 'cx-bubble cx-bubble-ai', 'data-stale': effectiveStale || undefined },
          streaming && h('div', { className: 'cx-stream-bar' },
            h('span', { className: 'row blue', role: 'status' }, h('i', { className: 'ds-spinner' }), stageText),
            visButton('停止', onStop, 'txt cx-stop-btn', 'player-stop')),
          effectiveStale && done && h('div', { className: 'cx-stale-note', role: 'status' },
            visIcon('info-circle', 14),
            h('span', null, '依据的材料已变更，本条仅供参考，草稿暂不可复制。')),
          isOfficialDirect && h('div', { className: 'cx-direct-badge', 'data-answer-mode': 'official_direct' },
            h('span', { className: 'cx-direct-pill' }, '官方知识直出'),
            h('span', { className: 'cx-direct-meta' }, answerCitations.length
              ? '已核对 ' + answerCitations.length + ' 份官方出处' : '官方核准口径')),
          answerText.trim() && h('div', {
            ref: bodyRef,
            className: 'cx-md' + (failed ? ' cx-msg-dim' : ''),
          }, ...coachRenderMarkdown(answerText, { streaming })),
          done && !effectiveStale && h(CoachQuotes, { quotes: Array.isArray(message.quotes) ? message.quotes : [], customerId }),
          done && answerText.trim() && h('div', { className: 'cx-answer-bar' },
            answerPriceBlocked
              ? h('span', { className: 'pill orange' }, '待核价 · 暂停复制')
              : visButton(copyNote || '复制回答', async () => setCopyNote(await copyDraft(plainAnswerText, bodyRef.current)), 'txt cx-copy-answer', 'copy')),
          done && validDrafts.length > 0 && h(CoachDraftCard, {
            key: (message.messageId || message.id) + ':' + validDrafts.length,
            drafts: validDrafts,
            knowledge: message.knowledge,
            answerCitations,
            stale: effectiveStale,
            canCreatePlan: Boolean(customerId && onCreatePlan),
            canAnotherDraft: Boolean(isLatest && !locked && !running && onAnotherDraft),
            onAnotherDraft,
            onCreatePlan,
            onViewPlan,
            planData,
          }),
          done && !effectiveStale && customerId && h(CoachNextStep, { key: 'next:' + (message.messageId || message.id), text: message.nextStep || '', onCreatePlan, onViewPlan, planData }),
          done && answerCitations.length > 0 && h(CoachCitations, { items: answerCitations }),
          hasNewMaterial && h('small', { className: 'cx-note-line' },
            visIcon('info-circle', 13), '此后有新沟通材料，如需结合最新内容可继续提问。'),
          done && message.invalidatedReason && h('small', { className: 'cx-note-line' },
            visIcon('info-circle', 13), '沟通材料已变化，本次已按最新资料回答。'),
          done && message.missingCalls > 0 && h('small', { className: 'cx-note-line cx-note-warn' },
            visIcon('alert-circle', 13), '有 ' + message.missingCalls + ' 次通话缺少完整转写，涉及约定请先核实。'),
          knowledgeNote && h('small', { className: 'cx-note-line' }, visIcon('info-circle', 13), knowledgeNote),
          failed && h('div', { className: 'cx-error' },
            h('p', { role: 'alert' }, message.error?.message || '生成未完成，请重试。'),
            !locked && !running && visButton('重试', () => onRetry?.(message), 'cx-retry-btn', 'refresh'))));
    }

    function CoachSuggestions({ items, compact = false, disabled = false, onPick }) {
      if (!Array.isArray(items) || !items.length) return null;
      return h('div', {
        className: 'cx-suggestions' + (compact ? ' cx-suggestions-compact' : ''),
        role: 'region',
        'aria-label': '推荐问题',
      }, ...items.map(item => h('button', {
        key: item.id,
        type: 'button',
        className: 'cx-sug',
        disabled,
        title: item.question,
        onClick: () => onPick?.(item),
      },
      h('span', { className: 'cut' }, compact || item.why ? item.label : item.question),
      !compact && h('small', null, item.why || (item.label === item.question ? '' : item.label)))));
    }

    function CoachCustomerPicker({ open, currentId, hasConversation = false, onSelect, onClear, onClose }) {
      const [query, setQuery] = useState('');
      const [items, setItems] = useState([]);
      const [nextCursor, setNextCursor] = useState('');
      const [asOf, setAsOf] = useState('');
      const [loading, setLoading] = useState(false);
      const [loadingMore, setLoadingMore] = useState(false);
      const [error, setError] = useState('');
      const [activeIdx, setActiveIdx] = useState(0);
      const [retryTick, setRetryTick] = useState(0);
      const scopeRef = useRef(null);
      const moreRef = useRef(null);

      useEffect(() => {
        if (!open) {
          setQuery('');
          setActiveIdx(0);
          setError('');
          return;
        }
        const ctrl = new AbortController();
        scopeRef.current = ctrl;
        moreRef.current?.abort();
        moreRef.current = null;
        setLoading(true);
        setError('');
        const run = async () => {
          try {
            const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', archived: '1', q: query.trim() });
            const res = await v2Request('/customers?' + params.toString(), { signal: ctrl.signal });
            if (ctrl.signal.aborted) return;
            setItems(Array.isArray(res?.items) ? res.items : []);
            setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
            setAsOf(typeof res?.asOf === 'string' ? res.asOf : '');
            setActiveIdx(0);
          } catch (failure) {
            if (ctrl.signal.aborted) return;
            setItems([]);
            setNextCursor('');
            setError(failure.message || '读取客户列表失败');
          } finally {
            if (!ctrl.signal.aborted) setLoading(false);
          }
        };
        const delay = query.trim() ? 180 : 0;
        const timer = delay ? setTimeout(() => void run(), delay) : (void run(), null);
        return () => {
          if (timer) clearTimeout(timer);
          ctrl.abort();
          moreRef.current?.abort();
        };
      }, [open, query, retryTick]);

      async function loadMore() {
        if (!nextCursor || loadingMore || loading) return;
        const ctrl = new AbortController();
        moreRef.current?.abort();
        moreRef.current = ctrl;
        setLoadingMore(true);
        try {
          const params = new URLSearchParams({ scope: 'mine', planBucket: 'all', archived: '1', q: query.trim(), cursor: nextCursor });
          if (asOf) params.set('asOf', asOf);
          const res = await v2Request('/customers?' + params.toString(), { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          const extra = Array.isArray(res?.items) ? res.items : [];
          setItems(prev => {
            const seen = new Set(prev.map(x => x.id));
            return [...prev, ...extra.filter(x => x?.id && !seen.has(x.id))];
          });
          setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
          if (typeof res?.asOf === 'string') setAsOf(res.asOf);
        } catch (failure) {
          if (!ctrl.signal.aborted) setError(failure.message || '加载更多失败');
        } finally {
          if (!ctrl.signal.aborted) setLoadingMore(false);
        }
      }

      if (!open) return null;
      const safeIdx = items.length ? Math.min(activeIdx, items.length - 1) : 0;
      return h('div', {
        className: 'cx-picker-backdrop',
        onClick: e => { if (e.target === e.currentTarget) onClose?.(); },
      },
      h('section', {
        className: 'cx-picker-dialog',
        role: 'dialog',
        'aria-label': '选择提问客户',
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } },
      },
      h('div', { className: 'cx-pop-head' },
        h('strong', null, '选择客户'),
        visTool('x', '关闭客户选择器', onClose, 'cx-pop-close')),
      h('p', { className: 'cx-picker-hint' },
        hasConversation ? '更换或移除客户会开始新对话，原对话可在「历史对话」中查看。' : '选择客户后将结合客户画像与聊天记录回答；更换客户会开始新对话。'),
      h('label', { className: 'cx-picker-search' },
        visIcon('search', 14),
        h('input', {
          type: 'search',
          autoFocus: true,
          value: query,
          'aria-label': '搜索我的客户',
          placeholder: '搜索客户姓名或机构…',
          onChange: e => setQuery(e.target.value),
          onKeyDown: e => {
            if (e.key === 'Escape') { e.preventDefault(); onClose?.(); return; }
            if (!items.length) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIdx(i => (i + 1) % items.length); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIdx(i => (i - 1 + items.length) % items.length); }
            else if (e.key === 'Enter' && !e.isComposing && !e.nativeEvent?.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              const pick = items[safeIdx];
              if (pick) onSelect?.(pick);
            }
          },
        })),
      currentId && h('button', {
        type: 'button', className: 'cx-picker-clear',
        onClick: () => onClear?.(),
      }, h('span', null, '切到「业务知识库问答」')),
      error && h('div', { className: 'cx-picker-error', role: 'alert' },
        h('span', null, error),
        visButton('重试', () => setRetryTick(n => n + 1), 'txt')),
      !error && loading && h('div', { className: 'cx-picker-state', role: 'status' }, '正在查找客户…'),
      !error && !loading && !items.length && h('div', { className: 'cx-picker-state' },
        query.trim() ? '没有找到匹配的客户，这里只列已生成档案的客户。' : '还没有已生成档案的客户。上传聊天截图、录音或写跟进记录，生成档案后会显示在这里。'),
      !error && items.length > 0 && h('ul', { className: 'cx-picker-list', role: 'listbox', 'aria-label': '客户列表' },
        ...items.map((item, idx) => h('li', { key: item.id, role: 'option', 'aria-selected': item.id === currentId },
          h('button', {
            type: 'button',
            className: 'cx-picker-item',
            'data-active': idx === safeIdx || undefined,
            'data-selected': item.id === currentId || undefined,
            onMouseEnter: () => setActiveIdx(idx),
            onClick: () => onSelect?.(item),
          },
          h('span', { className: 'cx-picker-name cut' }, visTitle(item)),
          h('span', { className: 'row' },
            item.contactRestricted && h('span', { className: 'pill orange' }, '勿扰'),
            item.grade?.grade && visGrade(item),
            item.id === currentId && h('span', { className: 'pill blue' }, '当前')))))),
      !error && nextCursor && h('div', { className: 'cx-picker-foot' },
        visButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore(), 'txt', null, { disabled: loadingMore }))));
    }

    function CoachHistoryDrawer({ open, activeConversationId, onPick, onClose, onRevoked }) {
      const [filter, setFilter] = useState('all');
      const [items, setItems] = useState([]);
      const [nextCursor, setNextCursor] = useState('');
      const [loading, setLoading] = useState(false);
      const [loadingMore, setLoadingMore] = useState(false);
      const [openingId, setOpeningId] = useState('');
      const [error, setError] = useState('');
      const [retryTick, setRetryTick] = useState(0);
      const openReqRef = useRef(null);
      const moreRef = useRef(null);
      const visibleItems = items.filter(item => filter === 'all' || (coachReplyHistory(item) ? 'reply' : 'kb') === filter);

      useEffect(() => {
        if (!open) {
          setFilter('all');
          setItems([]);
          setLoadingMore(false);
          setNextCursor('');
          openReqRef.current?.abort();
          openReqRef.current = null;
          setOpeningId('');
          return;
        }
        const ctrl = new AbortController();
        moreRef.current?.abort();
        moreRef.current = null;
        setLoading(true);
        setError('');
        const params = new URLSearchParams({ limit: '20' });
        v2Request('/coach/conversations?' + params.toString(), { signal: ctrl.signal })
          .then(res => {
            if (ctrl.signal.aborted) return;
            setItems(Array.isArray(res?.items) ? res.items : []);
            setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
          })
          .catch(failure => {
            if (ctrl.signal.aborted) return;
            if (v2Revocation(failure.code) === 'session') { onRevoked?.(failure.code); onClose?.(); return; }
            setItems([]);
            setNextCursor('');
            setError(failure.message || '读取历史对话失败');
          })
          .finally(() => { if (!ctrl.signal.aborted) setLoading(false); });
        return () => {
          ctrl.abort();
          moreRef.current?.abort();
          openReqRef.current?.abort();
        };
      }, [open, retryTick]);

      async function loadMore() {
        if (!nextCursor || loadingMore || loading) return;
        const ctrl = new AbortController();
        moreRef.current?.abort();
        moreRef.current = ctrl;
        setLoadingMore(true);
        try {
          const params = new URLSearchParams({ limit: '20', cursor: nextCursor });
          const res = await v2Request('/coach/conversations?' + params.toString(), { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          const extra = Array.isArray(res?.items) ? res.items : [];
          setItems(prev => {
            const seen = new Set(prev.map(x => x.conversationId));
            return [...prev, ...extra.filter(x => x?.conversationId && !seen.has(x.conversationId))];
          });
          setNextCursor(typeof res?.nextCursor === 'string' ? res.nextCursor : '');
        } catch (failure) {
          if (!ctrl.signal.aborted) setError(failure.message || '加载更多失败');
        } finally {
          if (!ctrl.signal.aborted) setLoadingMore(false);
        }
      }

      async function openConversation(item) {
        if (!item?.conversationId) return;
        openReqRef.current?.abort();
        const ctrl = new AbortController();
        openReqRef.current = ctrl;
        setOpeningId(item.conversationId);
        setError('');
        try {
          const data = await v2Request('/coach/conversations/' + encodeURIComponent(item.conversationId), { signal: ctrl.signal });
          if (ctrl.signal.aborted) return;
          if (data?.conversationId !== item.conversationId || coachReplyHistory(data) !== coachReplyHistory(item) || (data.customerId || null) !== (item.customerId || null)) {
            setError('历史对话与所选客户或模式不一致，请重新读取。');
            return;
          }
          onPick?.(data);
        } catch (failure) {
          if (ctrl.signal.aborted) return;
          if (v2Revocation(failure.code) === 'session') { onRevoked?.(failure.code); onClose?.(); return; }
          if (failure.status === 404) {
            setItems(prev => prev.filter(row => row.conversationId !== item.conversationId));
            setError('该对话不存在或已无权查看。');
          } else {
            setError(failure.message || '打开对话失败，请重试。');
          }
        } finally {
          if (openReqRef.current === ctrl) openReqRef.current = null;
          if (!ctrl.signal.aborted) setOpeningId('');
        }
      }

      if (!open) return null;
      return h('div', {
        className: 'cx-drawer-backdrop',
        onClick: e => { if (e.target === e.currentTarget) onClose?.(); },
      },
      h('aside', {
        className: 'cx-drawer',
        role: 'dialog',
        'aria-label': '历史对话',
        onKeyDown: e => { if (e.key === 'Escape') { e.stopPropagation(); onClose?.(); } },
      },
      h('div', { className: 'cx-drawer-head' },
        h('strong', { className: 'row' }, visIcon('history', 16), '历史对话'),
        visTool('x', '关闭历史对话', onClose, 'cx-pop-close')),
      h('div', { className: 'cx-drawer-tabs', role: 'group', 'aria-label': '历史对话筛选' },
        ...[['all', '全部'], ['kb', '知识库问答'], ['reply', '聊单回复']].map(([key, label]) =>
          visButton(label, () => setFilter(key), filter === key ? 'on' : '', null,
            { key, 'aria-pressed': filter === key, disabled: Boolean(openingId) }))),
      error && h('div', { className: 'cx-picker-error', role: 'alert' },
        h('span', null, error),
        visButton('重试', () => setRetryTick(n => n + 1), 'txt')),
      h('div', { className: 'cx-drawer-body' },
        !error && loading && h('div', { className: 'cx-picker-state', role: 'status' }, '正在读取历史对话…'),
        !error && !loading && !visibleItems.length && h('div', { className: 'cx-picker-state' },
          nextCursor ? '已加载的对话中没有此分类，可继续加载。' : '暂无此类历史对话。'),
        visibleItems.length > 0 && h('ul', { className: 'cx-history-list' },
          ...visibleItems.map(item => h('li', { key: item.conversationId },
            h('button', {
              type: 'button',
              className: 'cx-history-item',
              disabled: Boolean(openingId),
              'data-active': item.conversationId === activeConversationId || undefined,
              onClick: () => void openConversation(item),
            },
            h('span', { className: 'cx-history-title cut' }, item.title || '未命名对话'),
            h('span', { className: 'cx-history-meta' },
              h('span', { className: 'cx-history-badge', 'data-kind': coachReplyHistory(item) ? 'reply' : 'kb' }, coachReplyHistory(item) ? '聊单' : '知识库'),
              coachReplyHistory(item) && h('span', { className: 'cut' }, item.customerName || '未绑客户'),
              h('small', null, openingId === item.conversationId ? '正在打开…' : when(item.updatedAt))))))),
        nextCursor && h('div', { className: 'cx-picker-foot' },
          visButton(loadingMore ? '正在加载…' : '加载更多', () => void loadMore(), 'txt', null, { disabled: loadingMore })))));
    }

    const coachStyles = `
      ${v10Ui ? `
      .sales-native .ds-spinner { width: 13px; height: 13px; display: inline-block; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; flex: none; animation: dsh-turn .8s linear infinite; }
      @keyframes dsh-turn { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion:reduce) { .sales-native .ds-spinner { animation:none; } }

      .cx-shell {
        flex: 1;
        min-height: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        padding: 0;
        gap: 0;
        background: var(--bg);
        color: var(--ink);
        position: relative;
        overflow: hidden;
      }
      .cx-topbar {
        flex: none;
        min-height: 50px;
        padding: 10px 20px;
        border: 0;
        border-bottom: 1px solid var(--line);
        border-radius: 0;
        background: var(--bg);
        box-shadow: none;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .cx-topbar-title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .cx-topbar-title > svg { color: var(--ui-ai-accent, var(--blue)); }
      .cx-topbar-title h1 {
        margin: 0;
        font-size: 15.5px;
        font-weight: 600;
        letter-spacing: -.01em;
        color: var(--heading);
      }
      .cx-topbar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: none;
      }

      .cx-body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        position: relative;
        overflow: hidden;
        background: var(--bg);
        border: 0;
        border-radius: 0;
        box-shadow: none;
      }
      .cx-stream {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: var(--ui-scroll-thumb, var(--line-strong)) var(--ui-scroll-track, transparent);
      }
      .cx-stream-inner {
      ` : `
      .sales-native .ds-spinner { width: 13px; height: 13px; display: inline-block; border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%; flex: none; animation: dsh-turn .8s linear infinite; }
      @keyframes dsh-turn { to { transform: rotate(360deg); } }
      @media (prefers-reduced-motion:reduce) { .sales-native .ds-spinner { animation:none; } }

      .cx-shell {
        flex: 1;
        min-height: 0;
        width: 100%;
        display: flex;
        flex-direction: column;
        background: var(--bg);
        color: var(--ink);
        position: relative;
        overflow: hidden;
      }
      .cx-topbar {
        flex: none;
        min-height: 50px;
        padding: 8px 20px;
        border-bottom: 1px solid var(--line);
        background: var(--bg);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .cx-topbar-title {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        min-width: 0;
      }
      .cx-topbar-title h1 {
        margin: 0;
        font-size: 15.5px;
        font-weight: 600;
        color: var(--heading);
      }
      .cx-topbar-actions {
        display: flex;
        align-items: center;
        gap: 6px;
        flex: none;
      }

      .cx-body {
        flex: 1;
        min-height: 0;
        display: flex;
        flex-direction: column;
        position: relative;
        overflow: hidden;
      }
      .cx-stream {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        overscroll-behavior: contain;
        scrollbar-width: thin;
        scrollbar-color: var(--line-strong) transparent;
      }
      .cx-stream-inner {
      `}
        max-width: 768px;
        width: 100%;
        min-height: 100%;
        margin: 0 auto;
        padding: 24px 24px 28px;
        display: flex;
        flex-direction: column;
        gap: 24px;
      }
      .cx-transition {
        align-self: center;
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 12px;
        border-radius: 999px;
        background: var(--surface);
        border: 1px solid var(--line);
        color: var(--muted);
        font-size: 12px;
      }
      .cx-empty { margin: auto 0; display: grid; gap: 22px; }
      .cx-empty h2 { font-size: 20px; font-weight: 600; line-height: 1.4; color: var(--heading); }
      .cx-empty p { margin-top: 4px; font-size: 13.5px; color: var(--muted); }
      .cx-divider {
        display: flex;
        align-items: center;
        gap: 10px;
        margin: 6px 0;
        color: var(--warn);
        font-size: 12px;
      }
      .cx-divider::before, .cx-divider::after {
        content: "";
        flex: 1;
        height: 1px;
        background: var(--orange-stroke);
      }
      .cx-divider span {
        padding: 3px 10px;
        border-radius: 999px;
        background: var(--orange-soft);
        border: 1px solid var(--orange-stroke);
        white-space: nowrap;
      }

      .cx-state-card {
        max-width: 560px;
        width: 100%;
        margin: 36px auto 0;
        padding: 16px 18px;
        border-radius: 12px;
        border: 1px solid var(--line);
        background: var(--surface);
        display: grid;
        gap: 8px;
      }
      .cx-state-card[data-tone="warn"] {
        border-color: var(--orange-stroke);
        background: var(--orange-soft);
      }
      .cx-state-card[data-tone="warn"] strong { color: var(--warn); }
      .cx-state-card p { color: var(--muted); font-size: 13px; line-height: 1.6; }

      /* 左右对话气泡 */
      .cx-msg {
        display: flex;
        align-items: flex-start;
        gap: 10px;
        width: 100%;
      }
      .cx-msg-user { justify-content: flex-end; }
      .cx-msg-ai { justify-content: flex-start; }
      .cx-bubble {
        min-width: 0;
        border-radius: 14px;
        padding: 11px 14px;
        display: grid;
        gap: 10px;
        overflow-wrap: anywhere;
      }
      .cx-bubble-user {
        max-width: min(80%, 540px);
        background: var(--surface-hover);
        color: var(--ink);
      }
      .cx-bubble-ai {
        width: 100%;
        padding: 0;
        gap: 14px;
        color: var(--ink);
      }
      .cx-msg-att { display: flex; flex-wrap: wrap; gap: 6px; }
      .cx-msg-text {
        margin: 0;
        font-size: 13.5px;
        line-height: 1.72;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        color: var(--ink);
      }
      .cx-md {
        display: grid;
        gap: 8px;
        font-size: 13.5px;
        line-height: 1.72;
        color: var(--ink);
        overflow-wrap: anywhere;
        min-width: 0;
      }
      .cx-md-p { margin: 0; white-space: pre-wrap; }
      .cx-md-lead { font-size: 15.5px; font-weight: 600; line-height: 1.6; color: var(--heading); }
      .cx-md-h { margin: 4px 0 0; font-weight: 600; color: var(--heading); line-height: 1.45; }
      .cx-md-h1, .cx-md-h2 { font-size: 14.5px; }
      .cx-md-h3, .cx-md-h4 { font-size: 13.5px; }
      .cx-md-ul, .cx-md-ol {
        margin: 0;
        padding-left: 20px;
        display: grid;
        gap: 4px;
      }
      .cx-md-ul li, .cx-md-ol li { padding-left: 2px; }
      .cx-md-quote {
        margin: 0;
        padding: 6px 10px;
        border-left: 3px solid var(--blue-stroke);
        background: var(--well);
        border-radius: 0 7px 7px 0;
        color: var(--muted);
      }
      .cx-md-hr { border: 0; border-top: 1px solid var(--line); margin: 4px 0; }
      .cx-md-code {
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12px;
        padding: 1px 5px;
        border-radius: 4px;
        background: var(--well);
        border: 1px solid var(--line);
      }
      .cx-md-pre {
        margin: 0;
        padding: 9px 11px;
        border-radius: 8px;
        background: var(--well);
        border: 1px solid var(--line);
        overflow-x: auto;
        font-family: ui-monospace, Consolas, monospace;
        font-size: 12px;
        line-height: 1.55;
      }
      .cx-md-link { color: var(--focus); text-decoration: none; }
      .cx-md-link:hover { text-decoration: underline; }
      .cx-md-table-wrap {
        width: 100%;
        overflow-x: auto;
        border: 1px solid var(--line);
        border-radius: 8px;
        background: var(--card);
      }
      .cx-md-table {
        width: 100%;
        border-collapse: collapse;
        font-size: 12.5px;
        line-height: 1.55;
      }
      .cx-md-table th, .cx-md-table td {
        padding: 7px 10px;
        text-align: left;
        border-bottom: 1px solid var(--line);
        vertical-align: top;
      }
      .cx-md-table th {
        font-weight: 600;
        color: var(--heading);
        background: var(--surface);
        white-space: nowrap;
      }
      .cx-md-table tr:last-child td { border-bottom: 0; }
      .cx-msg-muted { color: var(--muted); font-size: 12.5px; }
      .cx-msg-dim { opacity: .62; }
      .cx-stream-bar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        font-size: 12.5px;
      }
      .cx-stop-btn { color: var(--muted); }
      .cx-stop-btn:hover { color: var(--err); }
      .cx-stale-note {
        display: flex;
        align-items: center;
        gap: 6px;
        padding: 6px 9px;
        border-radius: 8px;
        background: var(--orange-soft);
        border: 1px solid var(--orange-stroke);
        color: var(--warn);
        font-size: 12px;
      }
      .cx-quotes, .cx-next { display: flex; align-items: baseline; gap: 10px; font-size: 13px; line-height: 1.6; }
      .cx-quotes-label { flex: none; color: var(--muted); }
      .cx-quotes ul { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; min-width: 0; }
      .cx-quotes button {
        min-height: 0;
        padding: 0;
        border: 0;
        background: none;
        font: inherit;
        text-align: left;
        white-space: normal;
        overflow-wrap: anywhere;
        color: var(--ink);
      }
      .cx-quotes button:hover { background: none; color: var(--focus); text-decoration: underline; text-underline-offset: 3px; }
      .cx-next { padding: 10px 0; border-block: 1px solid var(--line); }
      .cx-next p { flex: 1; min-width: 0; margin: 0; color: var(--ink); overflow-wrap: anywhere; }
      .cx-next .txt { flex: none; padding-block: 0; }
      .cx-next-done { flex: none; display: inline-flex; align-items: baseline; gap: 8px; color: var(--ok); }
      .cx-answer-bar {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .cx-direct-badge {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .cx-direct-pill {
        display: inline-flex;
        align-items: center;
        min-height: 22px;
        padding: 1px 9px;
        border-radius: 999px;
        background: var(--blue-soft);
        border: 1px solid var(--blue-stroke);
        color: var(--blue);
        font-size: 11.5px;
        font-weight: 600;
      }
      .cx-direct-meta {
        font-size: 11.5px;
        color: var(--muted);
      }
      .cx-bubble-ai .cx-copy-answer {
        font-size: 12px;
      ${v10Ui ? `
        color: var(--muted);
        padding: 2px 0;
      }
      .cx-copy-answer:hover { color: var(--ink); }

      /* 回答气泡内的回复草稿卡 */
      .cx-draft {
        display: grid;
        gap: 10px;
        padding: 0 16px 14px;
        border-radius: 14px;
        background: var(--card);
        border: 1px solid var(--ui-ai-stroke, var(--line-strong));
        box-shadow: 0 6px 18px -12px rgba(94, 84, 232, .22);
      }
      .cx-draft[data-stale="true"] { background: var(--surface); border-color: var(--line); box-shadow: none; }
      .cx-draft-head {
        min-height: 42px;
        margin: 0 -16px;
        padding: 0 8px 0 16px;
        border-bottom: 1px solid var(--line);
        background: color-mix(in srgb, var(--ui-ai-soft, var(--purple-soft)) 45%, var(--card));
        border-radius: 14px 14px 0 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .cx-draft-tabs, .cx-rail-tabs { display: flex; gap: 18px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
      .cx-draft-tabs button, .cx-rail-tabs button {
        flex: none;
        min-height: 41px;
        padding: 0;
        border: 0;
        border-bottom: 2px solid transparent;
        border-radius: 0;
        background: none;
        font-size: 13px;
        font-weight: 400;
        color: var(--muted);
      }
      .cx-draft-tabs button:hover, .cx-rail-tabs button:hover { background: none; color: var(--ink); }
      .cx-draft-tabs button[aria-selected="true"], .cx-rail-tabs button[aria-selected="true"] { border-bottom-color: var(--ui-ai-accent, var(--blue)); color: var(--ui-ai-accent, var(--ink)); font-weight: 600; }
      .cx-draft-ops { flex: none; display: flex; align-items: center; gap: 8px; }
      .cx-draft-copy { border-color: transparent; }
      .cx-draft-foot { display: flex; flex-wrap: wrap; gap: 14px; }
      .cx-draft-foot .txt { padding-inline: 0; }
      .cx-draft-text {
        margin: 0;
        font-size: 14px;
        line-height: 1.72;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      ` : `
        color: var(--muted);
        padding: 2px 0;
      }
      .cx-copy-answer:hover { color: var(--ink); }

      /* 回答气泡内的回复草稿卡 */
      .cx-draft {
        display: grid;
        gap: 10px;
        padding: 0 16px 14px;
        border-radius: 12px;
        background: var(--card);
        border: 1px solid var(--line-strong);
      }
      .cx-draft[data-stale="true"] { background: var(--surface); }
      .cx-draft-head {
        min-height: 42px;
        margin: 0 -16px;
        padding: 0 8px 0 16px;
        border-bottom: 1px solid var(--line);
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .cx-draft-tabs, .cx-rail-tabs { display: flex; gap: 18px; min-width: 0; overflow-x: auto; scrollbar-width: none; }
      .cx-draft-tabs button, .cx-rail-tabs button {
        flex: none;
        min-height: 41px;
        padding: 0;
        border: 0;
        border-bottom: 2px solid transparent;
        border-radius: 0;
        background: none;
        font-size: 13px;
        font-weight: 400;
        color: var(--muted);
      }
      .cx-draft-tabs button:hover, .cx-rail-tabs button:hover { background: none; color: var(--ink); }
      .cx-draft-tabs button[aria-selected="true"], .cx-rail-tabs button[aria-selected="true"] { border-bottom-color: var(--blue); color: var(--ink); font-weight: 600; }
      .cx-draft-ops { flex: none; display: flex; align-items: center; gap: 8px; }
      .cx-draft-copy { border-color: transparent; }
      .cx-draft-foot { display: flex; flex-wrap: wrap; gap: 14px; }
      .cx-draft-foot .txt { padding-inline: 0; }
      .cx-draft-text {
        margin: 0;
        font-size: 14px;
        line-height: 1.72;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
      `}
        color: var(--ink);
      }
      .cx-draft-warn { margin: 0; }
      .cx-copy-note { color: var(--ok); font-size: 12px; }
      .cx-saved {
        display: grid;
        gap: 5px;
        padding: 9px 11px;
        border-radius: 8px;
        background: var(--green-soft);
        border: 1px solid var(--green-stroke);
        overflow-wrap: anywhere;
      }
      .cx-saved p { font-size: 13px; color: var(--ink); }

      /* 低调引用来源 */
      .cx-cites {
        display: flex;
        align-items: baseline;
        gap: 6px;
        flex-wrap: wrap;
        font-size: 11.5px;
        color: var(--muted);
        padding-top: 2px;
      }
      .cx-cites-label { flex: none; color: var(--subtle); }
      .cx-cites-list {
        list-style: none;
        margin: 0;
        padding: 0;
        display: flex;
        flex-wrap: wrap;
        gap: 5px 8px;
      }
      .cx-cites-list a, .cx-cites-list span {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        color: var(--muted);
        text-decoration: none;
        padding: 1px 6px;
        border-radius: 5px;
        background: var(--well);
        border: 1px solid var(--line);
      }
      .cx-cites-list a:hover { color: var(--focus); border-color: var(--blue-stroke); background: var(--blue-soft); }
      .cx-note-line {
        display: flex;
        align-items: flex-start;
        gap: 5px;
        color: var(--muted);
        font-size: 12px;
        line-height: 1.5;
      }
      .cx-note-line svg { margin-top: 2px; }
      .cx-note-warn { color: var(--warn); }
      .cx-error {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        flex-wrap: wrap;
        padding: 10px 12px;
        border: 1px solid var(--orange-stroke);
        color: var(--warn);
        background: var(--orange-soft);
        border-radius: 9px;
      }
      .cx-error p { margin: 0; line-height: 1.6; overflow-wrap: anywhere; flex: 1 1 200px; }

      .cx-jump-bottom {
        position: absolute;
        left: 50%;
        bottom: 10px;
        transform: translateX(-50%);
        z-index: 4;
        border-radius: 999px;
        padding: 4px 12px;
        background: var(--card);
        border: 1px solid var(--line-strong);
        box-shadow: 0 4px 14px rgba(15, 17, 21, 0.12);
        font-size: 12px;
        color: var(--ink);
      }

      /* 底部输入区 */
      .cx-dock {
        flex: none;
        background: var(--bg);
        padding: 0 24px 14px;
      }
      .cx-dock-inner {
        max-width: 720px;
        width: 100%;
        margin: 0 auto;
        display: grid;
        gap: 8px;
        position: relative;
      }
      .cx-shot-slot:empty { display: none; }
      .cx-shot-slot { display: grid; gap: 6px; max-height: min(46dvh, 420px); overflow-y: auto; }
      .cx-shot-slot .sales-soft-card { margin: 0; }

      /* 推荐问题：空白页竖排一问一行，对话中收成输入框上方的小字 */
      .cx-suggestions { border-top: 1px solid var(--line); }
      .cx-sug {
        width: 100%;
        min-height: 48px;
        padding: 10px 4px;
        justify-content: space-between;
        gap: 16px;
        border: 0;
        border-bottom: 1px solid var(--line);
        border-radius: 0;
        background: none;
      ${v10Ui ? `
        font-size: 14px;
        font-weight: 400;
        text-align: left;
      }
      .cx-sug:hover:not(:disabled) { background: var(--surface); color: var(--focus); }
      .cx-sug small { flex: none; }
      .cx-suggestions-compact { display: flex; gap: 18px; border: 0; overflow-x: auto; scrollbar-width: none; }
      .cx-suggestions-compact .cx-sug { width: auto; max-width: 260px; flex: none; min-height: 26px; padding: 2px 0; border: 0; font-size: 12.5px; color: var(--muted); }
      .cx-suggestions-compact .cx-sug:hover:not(:disabled) { background: none; }

      /* 右侧画像栏（细线分栏） */
      .cx-main { flex: 1; min-height: 0; display: flex; gap: 0; position: relative; }
      .cx-main > .cx-body { min-width: 0; }
      .cx-rail {
        width: 344px; flex: none; min-height: 0;
        border: 0;
        border-left: 1px solid var(--line);
        border-radius: 0;
        background: var(--bg);
        box-shadow: none;
        display: flex; flex-direction: column; overflow: hidden; overflow-wrap: anywhere;
      }
      .cx-shell[data-narrow] .cx-rail { position: absolute; inset: 0 0 0 auto; z-index: 6; width: min(360px, 100%); box-shadow: var(--ui-shadow-popover, -12px 0 36px rgba(15, 17, 21, 0.16)); }
      .cx-rail-veil { position: absolute; inset: 0; z-index: 5; background: rgba(15, 17, 21, 0.24); }
      .cx-rail-head { flex: none; padding: 16px 12px 0 20px; }
      .cx-rail-head h2 { font-size: 15.5px; }
      .cx-rail-head .row > :not(h2) { flex: none; }
      .cx-rail-head p { margin-top: 2px; padding-right: 8px; font-size: 13px; color: var(--muted); }
      .cx-rail-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 20px 20px; display: grid; gap: 14px; align-content: start; scrollbar-width: thin; scrollbar-color: var(--ui-scroll-thumb, var(--line-strong)) var(--ui-scroll-track, transparent); }
      .cx-rail-note {
        width: 100%;
        display: flex;
        align-items: center;
      ` : `
        font-size: 14px;
        font-weight: 400;
        text-align: left;
      }
      .cx-sug:hover:not(:disabled) { background: var(--surface); color: var(--focus); }
      .cx-sug small { flex: none; }
      .cx-suggestions-compact { display: flex; gap: 18px; border: 0; overflow-x: auto; scrollbar-width: none; }
      .cx-suggestions-compact .cx-sug { width: auto; max-width: 260px; flex: none; min-height: 26px; padding: 2px 0; border: 0; font-size: 12.5px; color: var(--muted); }
      .cx-suggestions-compact .cx-sug:hover:not(:disabled) { background: none; }

      /* 右侧画像栏 */
      .cx-main { flex: 1; min-height: 0; display: flex; position: relative; }
      .cx-main > .cx-body { min-width: 0; }
      .cx-rail { width: 344px; flex: none; min-height: 0; border-left: 1px solid var(--line); background: var(--bg); display: flex; flex-direction: column; overflow-wrap: anywhere; }
      .cx-shell[data-narrow] .cx-rail { position: absolute; inset: 0 0 0 auto; z-index: 6; width: min(360px, 100%); box-shadow: -12px 0 36px rgba(15, 17, 21, 0.16); }
      .cx-rail-veil { position: absolute; inset: 0; z-index: 5; background: rgba(15, 17, 21, 0.24); }
      .cx-rail-head { flex: none; padding: 16px 12px 0 20px; }
      .cx-rail-head h2 { font-size: 15.5px; }
      .cx-rail-head .row > :not(h2) { flex: none; }
      .cx-rail-head p { margin-top: 2px; padding-right: 8px; font-size: 13px; color: var(--muted); }
      .cx-rail-scroll { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 20px 20px; display: grid; gap: 14px; align-content: start; scrollbar-width: thin; scrollbar-color: var(--line-strong) transparent; }
      .cx-rail-note {
        width: 100%;
        display: flex;
        align-items: center;
      `}
        justify-content: space-between;
        gap: 12px;
        padding: 8px 12px;
        border: 1px solid var(--orange-stroke);
        border-radius: 8px;
        background: var(--orange-soft);
        color: var(--warn);
        font-size: 12.5px;
        font-weight: 400;
        text-align: left;
        white-space: normal;
      }
      .cx-rail-note:is(button):hover { background: var(--orange-soft); border-color: var(--warn); }
      .cx-review { display: grid; gap: 9px; padding: 10px 12px 12px; border: 1px solid var(--orange-stroke); border-radius: 10px; background: var(--card); }
      .cx-rail-quote {
        justify-self: start;
        max-width: 100%;
        min-height: 0;
        padding: 7px 11px;
        border: 0;
        border-radius: 3px 10px 10px 10px;
        background: var(--surface-hover);
        color: var(--muted);
        font-size: 12.5px;
        font-weight: 400;
        line-height: 1.6;
        text-align: left;
        white-space: normal;
      }
      .cx-rail-quote:is(button):hover { background: var(--blue-soft); color: var(--focus); }
      .cx-rail-msg { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12.5px; color: var(--ok); }
      .cx-rail-msg[data-error] { color: var(--err); }
      .cx-rail-tabs { justify-content: space-between; border-bottom: 1px solid var(--line); }
      .cx-rail-tabs button { min-height: 34px; margin-bottom: -1px; }
      .cx-facts { margin: 0; display: grid; gap: 12px; }
      .cx-fact { display: grid; grid-template-columns: 66px minmax(0, 1fr); gap: 10px; line-height: 22px; }
      .cx-fact dt { font-size: 12.5px; color: var(--muted); }
      .cx-fact dd { margin: 0; min-width: 0; display: grid; gap: 6px; justify-items: start; font-size: 13.5px; }
      .cx-fact-entry { width: 100%; display: grid; gap: 6px; }
      .cx-fact-line { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0 8px; }
      .cx-fact-val { min-width: 0; }
      .cx-fact-val[data-dim] { color: var(--muted); }
      .cx-fact-ops { display: inline-flex; flex-wrap: wrap; max-width:100%; gap: 10px; margin-left: auto; opacity: 0; }
      .cx-fact-ops:has([aria-expanded=true]), .cx-fact:is(:hover, :focus-within) .cx-fact-ops { opacity: 1; }
      .cx-fact .txt { min-height: 22px; padding: 0; }
      .cx-fact .cx-wait { color: var(--warn); }
      .cx-rail .cx-gaps { display: flex; flex-wrap: wrap; gap: 2px 14px; }
      .cx-gaps button { min-height: 22px; padding: 0; border: 0; border-bottom: 1px dashed var(--line-strong); border-radius: 0; background: none; color: var(--focus); font-size: 13px; font-weight: 400; }
      .cx-gaps button:hover:not(:disabled) { background: none; border-bottom-color: var(--blue); }
      .cx-rail-edit { width: 100%; display: grid; gap: 6px; }
      .cx-rail-edit input { width: 100%; height: 32px; padding: 0 10px; border: 1px solid var(--line-strong); background: var(--card); }
      .cx-rail-foot { flex: none; padding: 9px 20px; border-top: 1px solid var(--line); }
      .cx-rail-foot ul { margin: 4px 0; padding: 0; list-style: none; max-height: 30dvh; overflow-y: auto; display: grid; gap: 4px; font-size: 12px; color: var(--muted); }
      @media (hover: none) { .cx-fact-ops { opacity: 1; } }

      /* 粘贴文本抽屉 */
      /* 粘贴文本抽屉 */
      .cx-paste-panel {
        border: 1px solid var(--line-strong);
        border-radius: 10px;
        background: var(--surface);
        padding: 9px 11px;
        display: grid;
        gap: 6px;
      }
      .cx-paste-panel textarea {
        width: 100%;
        min-height: 76px;
        max-height: 180px;
        resize: vertical;
        border: 1px solid var(--line);
        border-radius: 8px;
      ${v10Ui ? `
        background: var(--card);
        padding: 8px 10px;
        font-size: 12.5px;
        line-height: 1.6;
        color: var(--ink);
      }

      /* 统一输入框 */
      .cx-composer {
        border: 1px solid var(--line-strong);
        border-radius: 15px;
        background: var(--card);
        padding: 9px 11px 9px 13px;
        display: grid;
        gap: 6px;
        box-shadow: var(--composer-shadow, 0 2px 10px rgba(15, 17, 21, 0.04));
        transition: border-color .16s ease, box-shadow .18s ease;
      }
      .cx-composer:focus-within {
        border-color: var(--ui-ai-accent, var(--blue));
        box-shadow: 0 0 0 3px var(--ui-ai-soft, var(--blue-soft)), var(--composer-shadow, 0 2px 10px rgba(15, 17, 21, 0.04));
      }
      .cx-composer[data-disabled="true"] {
        background: var(--surface);
        opacity: .92;
      }
      .cx-composer-top {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      ` : `
        background: var(--card);
        padding: 8px 10px;
        font-size: 12.5px;
        line-height: 1.6;
        color: var(--ink);
      }

      /* 统一输入框 */
      .cx-composer {
        border: 1px solid var(--line-strong);
        border-radius: 14px;
        background: var(--card);
        padding: 8px 10px 8px 12px;
        display: grid;
        gap: 6px;
        box-shadow: 0 2px 10px rgba(15, 17, 21, 0.04);
      }
      .cx-composer:focus-within {
        border-color: var(--blue);
        box-shadow: 0 0 0 3px var(--blue-soft);
      }
      .cx-composer[data-disabled="true"] {
        background: var(--surface);
        opacity: .92;
      }
      .cx-composer-top {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      `}
      }
      .cx-att-chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        padding: 1px 4px 1px 8px;
        border-radius: 999px;
        font-size: 11.5px;
        background: var(--well);
        border: 1px solid var(--line);
        color: var(--ink);
      }
      .cx-att-chip button {
        border: 0;
        background: transparent;
        min-height: 20px;
        padding: 0 4px;
        color: var(--muted);
      }
      .cx-input {
        width: 100%;
        min-height: 44px;
        max-height: 168px;
        field-sizing: content;
        resize: none;
        border: 0;
        outline: none;
        padding: 2px 2px;
        background: transparent;
        color: var(--ink);
        font-size: 13.5px;
        line-height: 1.6;
        overflow-y: auto;
      }
      .cx-composer-foot {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .cx-attach-wrap { position: relative; display: inline-flex; align-items: center; gap: 6px; }
      .cx-attach-btn {
        min-height: 28px;
        padding: 2px 9px;
        border-radius: 8px;
        color: var(--muted);
        border-color: var(--line);
        background: var(--surface);
        font-size: 12px;
      }
      .cx-attach-btn:hover:not(:disabled) { color: var(--ink); background: var(--surface-hover); }
      .cx-attach-menu {
        position: absolute;
        left: 0;
        bottom: calc(100% + 6px);
        z-index: 15;
        min-width: 210px;
        padding: 5px;
        border-radius: 10px;
        border: 1px solid var(--line-strong);
        background: var(--card);
        box-shadow: 0 10px 28px rgba(15, 17, 21, 0.16);
        display: grid;
        gap: 2px;
      }
      .cx-attach-item {
        width: 100%;
        justify-content: flex-start;
        border: 0;
        background: transparent;
        padding: 7px 9px;
        border-radius: 7px;
        font-size: 12.5px;
        font-weight: 400;
        color: var(--ink);
        text-align: left;
      }
      .cx-attach-item:hover:not(:disabled) { background: var(--surface-hover); }
      .cx-attach-item small { margin-left: auto; font-size: 11px; color: var(--subtle); }
      .cx-send-area { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; margin-left: auto; }
      .cx-shell .cx-voice-btn {
        width: 32px; min-height: 32px; padding: 0; border-radius: 9px;
        background: var(--card); border-color: var(--cx-line); color: var(--cx-tone);
      }
      .cx-shell .cx-voice-btn:hover:not(:disabled) { background: var(--cx-tint); }
      .cx-shell .cx-voice-btn[data-phase=recording]:not(:disabled) {
        background: var(--red-soft); color: var(--red); border-color: var(--red-stroke);
      }
      .cx-voice-status { color: var(--muted); font-size: 12px; font-variant-numeric: tabular-nums; }
      .cx-send-btn {
        min-height: 30px;
        padding: 0 13px;
        border-radius: 9px;
        font-size: 12.5px;
      }
      .cx-foot-hint {
        display: flex;
        align-items: center;
        justify-content: center;
        gap: 5px;
        font-size: 11.5px;
        color: var(--subtle);
      }

      /* 客户选择器弹层 */
      .cx-picker-backdrop, .cx-drawer-backdrop {
        position: fixed;
        inset: 0;
        z-index: 40;
        background: rgba(15, 17, 21, 0.32);
        display: flex;
      }
      .cx-picker-backdrop { align-items: center; justify-content: center; padding: 16px; }
      .cx-picker-dialog {
        width: min(440px, 100%);
        max-height: min(560px, 86dvh);
        background: var(--card);
        border: 1px solid var(--line-strong);
        border-radius: 14px;
        padding: 14px 16px;
        box-shadow: 0 18px 48px rgba(15, 17, 21, 0.22);
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .cx-picker-hint { font-size: 12px; color: var(--muted); line-height: 1.5; }
      .cx-picker-search {
        display: flex;
        align-items: center;
        gap: 8px;
        height: 36px;
        padding: 0 10px;
        border: 1px solid var(--line-strong);
        border-radius: 9px;
        background: var(--surface);
        color: var(--muted);
      }
      .cx-picker-search:focus-within { border-color: var(--blue); background: var(--card); }
      .cx-picker-search input { flex: 1; border: 0; outline: none; background: transparent; color: var(--ink); font-size: 13px; }
      .cx-picker-clear {
        justify-content: flex-start;
        padding: 7px 10px;
        border-radius: 8px;
        border: 1px dashed var(--line-strong);
        background: var(--surface);
        color: var(--muted);
        font-size: 12.5px;
      }
      .cx-picker-clear:hover { color: var(--ink); background: var(--surface-hover); }
      .cx-picker-list, .cx-history-list {
        list-style: none;
        margin: 0;
        padding: 0;
        overflow-y: auto;
        display: grid;
        gap: 4px;
      }
      .cx-picker-list { flex: 1; min-height: 0; }
      .cx-picker-item {
        width: 100%;
        justify-content: space-between;
        padding: 8px 10px;
        border: 1px solid transparent;
        border-radius: 8px;
        background: transparent;
        color: var(--ink);
        font-weight: 400;
        text-align: left;
      }
      .cx-picker-item:hover, .cx-picker-item[data-active="true"] { background: var(--surface-hover); }
      .cx-picker-item[data-selected="true"] { background: var(--blue-soft); border-color: var(--blue-stroke); }
      .cx-picker-name { font-size: 13px; font-weight: 500; }
      .cx-picker-state { padding: 18px 8px; text-align: center; color: var(--muted); font-size: 12.5px; }
      .cx-picker-error {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 8px 10px;
        border-radius: 8px;
        background: var(--red-soft);
        border: 1px solid var(--red-stroke);
        color: var(--err);
        font-size: 12.5px;
      }
      .cx-picker-foot { display: flex; justify-content: center; padding-top: 4px; }

      /* 历史对话抽屉 */
      .cx-drawer-backdrop { justify-content: flex-end; }
      .cx-drawer {
        width: min(360px, 100vw);
        height: 100%;
        background: var(--card);
        border-left: 1px solid var(--line-strong);
        box-shadow: -12px 0 36px rgba(15, 17, 21, 0.16);
        padding: 14px 14px 18px;
        display: flex;
        flex-direction: column;
        gap: 10px;
      }
      .cx-drawer-head {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding-bottom: 8px;
        border-bottom: 1px solid var(--line);
      }
      .cx-drawer-tabs { display: flex; gap: 6px; }
      .cx-drawer-tabs button { flex: 1; min-height: 28px; font-size: 12px; color: var(--muted); }
      .cx-drawer-tabs button.on { background: var(--blue-soft); border-color: var(--blue-stroke); color: var(--focus); font-weight: 600; }
      .cx-drawer-body { flex: 1; min-height: 0; overflow-y: auto; display: flex; flex-direction: column; gap: 6px; }
      .cx-history-list li { min-width: 0; width: 100%; }
      .cx-history-item {
        width: 100%;
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: flex-start;
        gap: 5px;
        padding: 9px 10px;
        border: 1px solid var(--line);
        border-radius: 9px;
        background: var(--bg);
        text-align: left;
        font-weight: 400;
      }
      .cx-history-item:hover:not(:disabled) { background: var(--surface-hover); border-color: var(--line-strong); }
      .cx-history-item[data-active="true"] { background: var(--blue-soft); border-color: var(--blue-stroke); }
      .cx-history-title {
        display: block;
        width: 100%;
        text-align: left;
        font-size: 13px;
        font-weight: 500;
        color: var(--ink);
      }
      .cx-history-meta {
        width: 100%;
        min-width: 0;
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .cx-history-meta .pill {
        max-width: 68%;
        overflow: hidden;
        text-overflow: ellipsis;
      ${v10Ui ? `
        white-space: nowrap;
      }
      .cx-history-meta small {
        flex: none;
        margin-left: auto;
        white-space: nowrap;
        text-align: right;
      }

      @media (max-width: 640px) {
        .cx-shell { padding: 0; gap: 0; }
        .cx-topbar, .cx-body, .cx-rail { border-radius: 0; }
        .cx-topbar { padding: 8px 12px; }
        .cx-stream-inner { padding: 16px 12px 20px; gap: 18px; }
        .cx-dock { padding: 8px 12px 12px; }
        .cx-bubble-user { max-width: 88%; }
        .cx-sug small { display: none; }
      }
      ` : `
        white-space: nowrap;
      }
      .cx-history-meta small {
        flex: none;
        margin-left: auto;
        white-space: nowrap;
        text-align: right;
      }

      @media (max-width: 640px) {
        .cx-topbar { padding: 8px 12px; }
        .cx-stream-inner { padding: 16px 12px 20px; gap: 18px; }
        .cx-dock { padding: 8px 12px 12px; }
        .cx-bubble-user { max-width: 88%; }
        .cx-sug small { display: none; }
      }
      `}

      /* 两种外壳共用的军师分区（统一信任蓝 + 靛蓝语义） */
      .cx-shell {
        --cx-kb: var(--ui-accent, #266df0);
        --cx-reply: var(--ui-ai-accent, #4f46e5);
        --cx-tone: var(--cx-kb);
        --cx-tint: color-mix(in srgb, var(--cx-tone) 8%, var(--card));
        --cx-line: color-mix(in srgb, var(--cx-tone) 26%, var(--card));
        container: coach / inline-size;
      }
      [data-theme=dark] .cx-shell { --cx-kb: #5c9dff; --cx-reply: #a5b4fc; }
      .cx-shell[data-mode=reply] { --cx-tone: var(--cx-reply); }
      .cx-shell .cx-topbar { flex-wrap: wrap; gap: 8px; padding: 10px 16px; }
      .cx-modes, .cx-empty .cx-suggestions {
        display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; border: 0;
      }
      .cx-modes { flex: 1 1 505px; max-width: 700px; }
      .cx-shell [data-kind=kb] { --kind: var(--cx-kb); }
      .cx-shell [data-kind=reply] { --kind: var(--cx-reply); }
      .cx-modes .cx-mode {
        display: flex; align-items: center; justify-content: flex-start; gap: 10px;
        padding: 10px 13px; border: 1px solid var(--line); background: var(--card);
        border-radius: 12px; color: var(--heading); text-align: left; white-space: normal;
      }
      .cx-modes .cx-mode[aria-pressed=true], .cx-modes .cx-mode:hover:not(:disabled) {
        border-color: var(--kind); background: color-mix(in srgb, var(--kind) 8%, var(--card)); color: var(--kind);
      }
      .cx-mode svg { color: var(--kind); flex: none; }
      .cx-mode strong { font-size: 14px; }
      .cx-mode small { display: block; font-size: 12px; color: var(--muted); font-weight: 400; margin-top: 3px; }
      .cx-mode b, .cx-history-badge {
        color: var(--kind); background: color-mix(in srgb, var(--kind) 12%, var(--card));
        border-radius: 5px; font-size: 11px; padding: 2px 6px; font-weight: 600; flex: none;
      }
      .cx-mode b { margin-left: 8px; white-space: nowrap; }
      .cx-history-meta small { flex: none; margin-left: auto; }
      .cx-shell .cx-drawer-tabs button { padding-inline: 4px; }
      .cx-shell .cx-drawer-tabs button.on:last-child { background: color-mix(in srgb, var(--cx-reply) 10%, var(--card)); color: var(--cx-reply); border-color: var(--cx-reply); }
      .cx-context {
        display: flex; flex-wrap: wrap; align-items: center; gap: 6px 9px; flex: none;
        margin: 0 16px; padding: 6px 12px; border-radius: 10px;
        background: var(--cx-tint); color: var(--cx-tone); border: 1px solid var(--cx-line); font-size: 12px;
      }
      .cx-context strong { font-size: 13px; max-width: 100%; }
      .cx-scope { background: var(--card); padding: 2px 8px; border-radius: 20px; }
      .cx-context button { margin-left: auto; color: inherit; font-size: 12px; }
      .cx-shell .cx-empty .cx-sug, .cx-shell .cx-recent button {
        background: var(--card); display: flex; flex-direction: column-reverse; align-items: flex-start;
        border: 1px solid var(--line); border-radius: 12px; gap: 6px; min-width: 0;
        padding: 14px; font-size: 13px; white-space: normal; line-height: 1.55; color: var(--ink);
      }
      .cx-shell .cx-empty .cx-sug { justify-content: flex-end; }
      .cx-shell .cx-empty .cx-sug .cut { white-space: normal; overflow-wrap: anywhere; }
      .cx-shell .cx-empty .cx-sug small { display: block; color: var(--cx-tone); font-weight: 600; font-size: 13px; }
      .cx-shell .cx-empty .cx-sug:hover:not(:disabled), .cx-shell .cx-recent button:hover {
        border-color: var(--cx-line); background: var(--cx-tint);
      }
      .cx-temp-actions, .cx-recent, .cx-ocr-progress { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
      .cx-recent, .cx-ocr-progress { color: var(--muted); font-size: 13px; }
      .cx-shell .cx-recent button { flex-direction: row; align-items: center; padding: 4px 10px; border-radius: 18px; max-width: 190px; }
      .cx-temp-preview { max-height: 110px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13px; }
      .cx-customer-actions { display: flex; flex-wrap: wrap; gap: 5px; min-width: 0; }
      .cx-customer-actions .cx-kb-link { color: var(--cx-kb); }
      .cx-composer .cx-customer-actions button:first-child { display: block; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; max-width: 180px; }
      .cx-composer .cx-customer-actions svg { vertical-align: middle; }
      .cx-shell .cx-composer:focus-within { border-color: var(--cx-tone); box-shadow: 0 0 0 3px var(--cx-tint); }
      .cx-shell .cx-send-btn.primary, .cx-shell .cx-temp-actions .primary { background: var(--cx-tone); color: var(--card); border-color: var(--cx-tone); }
      @container coach (max-width: 760px) {
        .cx-modes { max-width: none; flex-basis: 100%; }
        .cx-modes .cx-mode { padding: 8px; }
        .cx-mode svg { display: none; }
        .cx-context { margin-inline: 8px; }
        .cx-context .cx-scope { display: none; }
        .cx-topbar-actions { margin-left: auto; }
      }
      @container coach (max-width: 540px) {
        .cx-empty .cx-suggestions { grid-template-columns: 1fr; }
        .cx-mode strong { font-size: 13px; }
        .cx-mode b { padding-inline: 3px; margin-left: 3px; }
        .cx-shell .cx-composer-foot { flex-wrap: wrap; }
      }
    `;

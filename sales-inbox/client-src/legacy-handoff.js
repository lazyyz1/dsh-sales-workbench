    // Retained for migration tests only. Not part of files.json or a runtime route.
    const hitLevel = level => level === 'block' ? '阻断' : level === 'warn' ? '提醒' : level;
    // 成交交接：历史版本 + 新建草稿（承诺逐条，红线命中按条标注；阻断项保存后单独提醒）。
    function markedPromises(body) {
      return body.promises.map((text, index) => {
        const hits = (body.redlineHits || []).filter(hit => hit.index === index);
        const level = hits.some(hit => hit.level === 'block') ? 'block' : hits.some(hit => hit.level === 'warn') ? 'warn' : '';
        return { number: index + 1, text, hits, level };
      });
    }
    function handoffInput(promises, notes) {
      if (promises.length > 20) throw new Error('最多可添加 20 条承诺。');
      const lines = promises.map((value, index) => {
        if (!value.trim()) throw new Error('请填写或移除第 ' + (index + 1) + ' 条空承诺。');
        if (v2Length(value) > 200) throw new Error('第 ' + (index + 1) + ' 条承诺超过 200 字。');
        return value.trim();
      });
      if (v2Length(notes) > 2000) throw new Error('备注不能超过 2000 字。');
      return { promises: lines, notes: notes.trim() };
    }

    function HandoffPacket({ packet, open, personId }) {
      const { body } = packet;
      const by = packet.createdByName?.trim() || (personId && personId === packet.createdBy ? '我' : '同事');
      return h('details', { className: 'sales-disclosure sales-v2-packet', open: open || undefined },
        h('summary', null, '版本 ' + packet.version + ' · ' + crmStamp(packet.createdAt) + ' · 提交人 ' + by + ' · ' +
          body.promises.length + ' 条承诺 · ' + body.redlineHits.length + ' 项红线命中'),
        caption(['客户 ' + (body.customerName || '未记录'), '负责人 ' + (body.owner?.name || body.owner?.id || '未记录'),
          '评级 ' + (crmGrades[body.grade?.grade] || '待评估') + (body.grade?.decayed ? '（已降级）' : ''),
          body.tags?.length ? '标签 ' + body.tags.map(tag => crmTagCaption(tag.kind) + ' · ' + tag.value).join('，') : ''].filter(Boolean).join(' · ')),
        h('strong', null, '成交记录'),
        body.deals.length ? h('ul', { className: 'sales-v2-refs' }, ...body.deals.map(deal => h('li', { key: deal.id },
          [deal.product || '未填写产品', deal.amount == null ? '金额未记录' : deal.amount + ' 元'].join(' · ')))) : caption('暂无已确认成交记录。'),
        h('strong', null, '承诺与红线'),
        body.promises.length ? h('ol', { className: 'sales-v2-promises' }, ...markedPromises(body).map(line =>
          h('li', { key: line.number, 'data-level': line.level || undefined }, line.text,
            ...line.hits.map((hit, index) => h('small', { key: index, 'data-level': hit.level }, hitLevel(hit.level) + ' · ' + redlineRule(hit.rule))))))
          : caption('无承诺。'),
        h('strong', null, '备注'), h('p', { className: 'sales-v2-text' }, body.notes || '无备注'));
    }

    function CrmHandoff({ id, version, won, personId, onVersion, bare = false }) {
      const [packets, setPackets] = useState(null);
      const [promises, setPromises] = useState(['']);
      const [notes, setNotes] = useState('');
      const [busy, setBusy] = useState(false);
      const [notice, setNotice] = useState(null);
      const [blocked, setBlocked] = useState(null);
      const [openId, setOpenId] = useState('');
      const pending = useRef(null);
      const scope = useRef(null);
      const path = '/customers/' + encodeURIComponent(id);
      async function history(signal = scope.current?.signal) {
        try {
          const result = await v2Request(path + '/handoffs', { signal });
          if (!signal?.aborted) setPackets(result.items);
        } catch (failure) {
          if (!signal?.aborted) setNotice({ error: true, text: '历史版本读取失败：' + failure.message });
        }
      }
      useEffect(() => {
        const controller = new AbortController();
        scope.current = controller;
        void history(controller.signal);
        return () => controller.abort();
      }, [id]);
      async function submit(event) {
        event.preventDefault();
        if (busy) return;
        let fields;
        try { fields = handoffInput(promises, notes); }
        catch (failure) { return setNotice({ error: true, text: failure.message }); }
        // 上次结果未确认时只能用原内容重试，沿用同一个幂等键，避免重复登记。
        if (pending.current && pending.current.fields !== JSON.stringify(fields)) {
          return setNotice({ error: true, text: '上次保存结果未确认，请用原内容重试。' });
        }
        pending.current ??= { key: crypto.randomUUID(), fields: JSON.stringify(fields) };
        const signal = scope.current.signal;
        setBusy(true);
        setNotice(null);
        setBlocked(null);
        try {
          const packet = await v2Request(path + '/handoffs', { method: 'POST', signal,
            json: { customerVersion: version, idempotencyKey: pending.current.key, ...fields } });
          if (signal.aborted) return;
          pending.current = null;
          setPromises(['']);
          setNotes('');
          setOpenId(packet.id);
          setPackets(list => [packet, ...(list || []).filter(item => item.id !== packet.id)]);
          setNotice({ text: '已保存版本 ' + packet.version + '。' });
          const blockedLines = markedPromises(packet.body).filter(line => line.level === 'block');
          if (blockedLines.length) setBlocked({ version: packet.version, lines: blockedLines });
          void history(signal);
        } catch (failure) {
          if (signal.aborted) return;
          if (failure.code === 'VERSION_CONFLICT') {
            pending.current = null;
            await onVersion?.();
            return setNotice({ error: true, text: '客户已更新，请确认后再提交。' });
          }
          if (failure.code === 'NOT_WON' || failure.code === 'DEAL_REQUIRED' || crmErrorAction(failure) === 'missing') pending.current = null;
          const uncertain = !failure.status || failure.status >= 500 || failure.code === 'INVALID_RESPONSE';
          if (!uncertain) pending.current = null;
          setNotice({ error: true, text: failure.message + (uncertain ? ' 请用原内容重试，以免重复登记。' : '') });
        } finally {
          if (!signal.aborted) setBusy(false);
        }
      }
      const ordered = [...(packets || [])].sort((a, b) => b.version - a.version);
      const inner = [
        notice && caption(notice.text, { key: 'nt', role: notice.error ? 'alert' : 'status', className: 'sales-feedback', 'data-error': notice.error }),
        blocked && h('section', { key: 'blk', className: 'sales-soft-card sales-v2-blocked', role: 'alert' },
          h('strong', null, '版本 ' + blocked.version + ' 已保存，以下承诺命中阻断规则'),
          h('ul', null, ...blocked.lines.map(line => h('li', { key: line.number }, '第 ' + line.number + ' 条 · ' + line.text + '（' +
            line.hits.filter(hit => hit.level === 'block').map(hit => redlineRule(hit.rule)).join('、') + '）'))),
          quietButton('知道了', { onClick: () => setBlocked(null) })),
        packets === null ? caption('正在读取交接版本…', { key: 'ld' }) : ordered.length
          ? h('div', { key: 'list', className: 'sales-v2-answer' }, ...ordered.map(packet => h(HandoffPacket, { key: packet.id, packet, open: packet.id === openId, personId })))
          : caption('暂无交接版本。', { key: 'none' }),
        won ? h('form', { key: 'form', className: 'sales-soft-card sales-form', onSubmit: submit, 'aria-label': '新建交接草稿' },
          h('strong', null, '新建交接草稿'),
          caption('写下对客户的承诺，保存时会按红线规则逐条核对。'),
          ...promises.map((value, index) => h('div', { key: index, className: 'sales-v2-promise-row' },
            h('label', null, '承诺 ' + (index + 1), h('textarea', { rows: 2, value, disabled: busy || Boolean(pending.current),
              onChange: event => setPromises(list => list.map((item, at) => at === index ? event.target.value : item)) }),
            h('small', { className: v2Length(value) > 200 ? 'sales-warning' : 'sales-muted' }, v2Length(value) + '/200 字')),
            quietButton('移除', { disabled: busy || Boolean(pending.current), 'aria-label': '移除承诺 ' + (index + 1),
              onClick: () => setPromises(list => list.filter((_, at) => at !== index)) }))),
          h('div', null, quietButton('添加承诺', { disabled: busy || promises.length >= 20 || Boolean(pending.current),
            onClick: () => setPromises(list => [...list, '']) }), h('small', { className: 'sales-muted' }, ' ' + promises.length + '/20 条')),
          h('label', null, '备注', h('textarea', { rows: 3, value: notes, disabled: busy || Boolean(pending.current), onChange: event => setNotes(event.target.value) }),
            h('small', { className: v2Length(notes) > 2000 ? 'sales-warning' : 'sales-muted' }, v2Length(notes) + '/2000 字')),
          h('div', { className: 'sales-actions' }, button(busy ? '保存中…' : pending.current ? '用原内容重试' : '保存交接草稿',
            { type: 'submit', className: 'sales-button sales-primary', disabled: busy })))
          : caption('仅已成交客户可生成交接。', { key: 'notwon' }),
      ];
      if (bare) {
        return h('section', { className: 'sales-soft-card', 'aria-label': '成交交接' },
          h('strong', { style: { fontSize: '13px' } }, '成交交接'),
          ...inner);
      }
      return h('details', { className: 'sales-disclosure', open: won || undefined }, h('summary', null, '成交交接'), ...inner);
    }

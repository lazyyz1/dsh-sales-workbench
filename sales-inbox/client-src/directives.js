    function SalesDirectivePanel({ owner, onOpen }) {
      const target = salesDirectiveParam(new URLSearchParams(window.location.search));
      const [view, setView] = useState(null);
      const [opened, setOpened] = useState(Boolean(target));
      const inbox = useRef(null);
      const dialog = useRef(null);
      useEffect(() => {
        const controller = new AbortController();
        const generation = v2SessionGeneration;
        const current = salesDirectiveInbox({ target, signal:controller.signal, publish:setView,
          request:(path, options) => v2Request(path, { ...options, expectedEmployee:owner }) });
        inbox.current = current;
        function clear() {
          controller.abort();
          setView(null);
          setOpened(false);
        }
        function check() {
          if (generation !== v2SessionGeneration) clear();
        }
        const refresh = () => { if (!document.hidden) current.refresh(); };
        v2SessionListeners.add(check);
        document.addEventListener('visibilitychange', refresh);
        window.addEventListener('sales-account-changed', refresh);
        current.refresh();
        return () => {
          controller.abort();
          v2SessionListeners.delete(check);
          window.removeEventListener('sales-account-changed', refresh);
          document.removeEventListener('visibilitychange', refresh);
        };
      }, [owner, target]);
      useEffect(() => {
        const node = dialog.current;
        if (!node || !opened || !view?.loaded) return;
        node.showModal();
        return () => node.close();
      }, [opened, view?.loaded]);
      if (!view?.loaded || (!opened && !view.count && !target)) return null;
      const { finished, count, visible, busy, error, focus } = view;
      const { drafts, select, refresh, act } = inbox.current;
      const close = () => setOpened(false);
      const tab = (done, label) => quietButton(label, { 'aria-pressed':finished === done, disabled:busy,
        onClick:() => select(done) });
      return h(Fragment, null,
        h('button', { className:'v-directive-bar', type:'button', onClick:() => { setOpened(true); refresh(); } },
          '上级交办 · ' + count + ' 条待处理', h('span', null, '查看并回执 ›')),
        opened && h('dialog', { ref:dialog, className:'v-directives', 'aria-label':'上级交办', onCancel:close },
          h('header', null, h('strong', null, '上级交办'), quietButton('关闭', { onClick:close })),
          h('div', { className:'v-directive-actions' }, tab(false, '待处理'), tab(true, '已完结'),
            quietButton(busy ? '更新中…' : '刷新', { disabled:busy, onClick:refresh })),
          error && h('p', { role:'alert' }, error),
          !error && !visible.length && !busy && caption('暂无交办'),
          ...visible.map(d => h('article', { key:d.id, 'data-focus':focus === d.id },
            h('header', null, h('strong', null, d.title), h('span', null, d.state)),
            caption(d.meta), d.overdue && h('strong', { className:'v-directive-warning' }, '已逾期'),
            d.warning && h('strong', { className:'v-directive-warning' }, d.warning),
            d.contextLabel && h('div', null, '关联客户 · ' + d.contextLabel),
            h('div', { className:'v-directive-text' }, d.instruction),
            d.receiptText && h('div', { className:'v-directive-receipt' }, '办理回执 · ' + d.receiptText),
            d.pending && h(Fragment, null,
              h('div', { className:'v-directive-actions' },
                d.customer && quietButton('直达客户卡', { disabled:busy, onClick:() => { close(); onOpen(d.customer); } }),
                d.status === 'dispatched' && quietButton('收到处理中', { disabled:busy, onClick:() => act(d.id,'accept') })),
              h(DirectiveReceipt, { item:d, drafts, busy, act }))))));
    }

    function DirectiveReceipt({ item, drafts, busy, act }) {
      const [text, set] = useState(drafts.get(item.id) || '');
      return h(Fragment, null,
        h('textarea', { rows:3, disabled:busy, value:text, 'aria-label':'办理回执（5–500 字）', placeholder:'填写办理结果（5–500 字）',
          onChange:e => { drafts.set(item.id, e.target.value); set(e.target.value); } }),
        h('div', { className:'v-directive-actions' },
          button('提交回执并完成', { disabled:busy || !validDirectiveReceipt(text), onClick:() => act(item.id,'complete') }),
          caption([...text.trim()].length + ' 字 · 需 5–500 字')));
    }

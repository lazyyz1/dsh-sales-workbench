
    // The server owns batch selection, ordering, purchase restrictions and evidence.
    const reviewReasons = {
      attemptOnly: '仅有未接通记录',
      noEvidence: '暂未看到进线后的跟进依据',
      verifyTarget: '核实事项',
    };
    function reviewSnapshot(data) {
      const unavailable = { status: 'unavailable' };
      if (data?.schemaVersion !== 1) return unavailable;
      const { businessDate, asOf, total, followed, actionable, items } = data;
      if (typeof asOf !== 'string' || !Number.isFinite(Date.parse(asOf))) return unavailable;
      // Beijing 22:00 is 14:00 UTC. Only check consistency, never ask for a client-selected date.
      const completed = new Date(Date.parse(asOf) - 14 * 3600000);
      if (completed.toISOString().slice(0, 10) !== businessDate) return unavailable;
      const batch = { businessDate, asOf, nextCutoff: Date.parse(businessDate + 'T14:00:00Z') + 86400000 };
      if (data.status === 'partial' || data.status === 'unavailable') return { ...batch, status: data.status };
      if (data.status !== 'ok' || ![total, followed, actionable].every(n => Number.isSafeInteger(n) && n >= 0) ||
          followed + actionable > total || !Array.isArray(items) || actionable !== items.length) return unavailable;
      const ids = new Set();
      for (const item of items) {
        if (typeof item?.customerId !== 'string' || !/^[A-Za-z0-9_.-]{1,128}$/.test(item.customerId) ||
            ids.has(item.customerId) || typeof item.customerName !== 'string' || !item.customerName.trim() ||
            typeof item.reason !== 'string' || !Object.hasOwn(reviewReasons, item.reason)) return unavailable;
        ids.add(item.customerId);
      }
      return { ...batch, status: 'ok', items, actionable };
    }

    // Only mounted review cards subscribe. Detail revocation never depends on a DOM event.
    const reviewInvalidations = new Set();
    function invalidateReview() {
      for (const fn of reviewInvalidations) fn();
    }

    function watchReview(owner, show, request = v2Request) {
      let current, timer, cutoff, enabled = false, closed = false, newest = -Infinity;
      const allowed = () => owner && v2Token?.cohortReviewFor === owner;
      function cancel() {
        clearTimeout(timer);
        current?.abort();
        current = null;
      }
      function clear(value = null) {
        cancel();
        clearTimeout(cutoff);
        show(value);
      }
      function schedule(delay) {
        clearTimeout(timer);
        timer = setTimeout(() => read(), delay);
      }
      function session() {
        if (closed) return;
        if (!allowed()) {
          enabled = false;
          clear();
        } else if (!enabled) {
          enabled = true;
          void read();
        }
      }
      function offline() {
        clear(enabled ? { status: 'unavailable' } : null);
      }
      function hide() { clear(); }
      function invalidate() {
        if (!enabled) return;
        clear();
        wake();
      }
      function wake() {
        if (document.hidden) return hide();
        if (!enabled) return;
        cancel();
        schedule(80);
      }
      async function read(pick) {
        if (closed || !enabled || !allowed() || document.hidden) return;
        if (navigator.onLine === false) return offline();
        cancel();
        const controller = current = new AbortController();
        const started = Date.now();
        const valid = () => !closed && current === controller && !controller.signal.aborted &&
          allowed() && !document.hidden;
        try {
          const data = await request('/customers/cohort-review/mine', {
            signal: controller.signal, reviewOwner: owner, timeoutMs: 10000,
          });
          if (!valid()) return;
          const view = reviewSnapshot(data);
          if (view.nextCutoff) {
            const at = Date.parse(view.asOf);
            const remaining = view.nextCutoff - at - Math.max(0, Date.now() - started);
            if (at < newest || remaining <= 0) {
              clear({ status: 'unavailable' });
              schedule(at < newest ? 30000 : 500);
              return;
            }
            newest = at;
            clearTimeout(cutoff);
            cutoff = setTimeout(() => {
              newest = view.nextCutoff;
              clear();
              void read();
            }, remaining);
          }
          show(view);
          schedule(60000);
          // A transfer may have happened while the tab was open. Only pick a
          // still-actionable customer, then let the existing detail route authorize again.
          if (pick && view.items?.some(item => item.customerId === pick.id)) pick.open();
        } catch (error) {
          if (!valid()) return;
          if ([401, 403, 404, 405].includes(error.status) || v2Revocation(error.code)) {
            enabled = false;
            clear();
          } else {
            clear({ status: 'unavailable' });
            schedule(60000);
          }
        }
      }
      v2SessionListeners.add(session);
      reviewInvalidations.add(invalidate);
      const events = [[window,'focus',wake], [window,'pageshow',wake], [window,'pagehide',hide],
        [window,'online',wake], [window,'offline',offline], [document,'visibilitychange',wake],
        [window,'sales-account-changed',invalidate], [window,'sales-customer-updated',invalidate]];
      for (const [target, name, fn] of events) target.addEventListener(name, fn);
      session();
      return {
        refresh: read,
        close() {
          closed = true;
          cancel();
          clearTimeout(cutoff);
          v2SessionListeners.delete(session);
          reviewInvalidations.delete(invalidate);
          for (const [target, name, fn] of events) target.removeEventListener(name, fn);
        },
      };
    }

    function CohortReview({ owner, revision, activeId, onOpen }) {
      const [result, setResult] = useState(null);
      const [folded, setFolded] = useState(Boolean(v10Ui));
      const [expanded, setExpanded] = useState(false);
      const [picked, setPicked] = useState(null);
      const reader = useRef(null);
      const cardRef = useRef(null);
      const active = useRef(activeId);
      active.current = activeId;
      useEffect(() => {
        const watch = watchReview(owner, view => setResult(view && { owner, revision, view }));
        reader.current = watch;
        return () => { watch.close(); reader.current = null; };
      }, [owner, revision]);
      const view = result?.owner === owner && result.revision === revision ? result.view : null;
      const day = view?.businessDate;
      const lastDay = useRef(null);
      useEffect(() => {
        if (!day || lastDay.current === day) return;
        lastDay.current = day;
        setExpanded(false);
        setFolded(Boolean(v10Ui));
        setPicked(null);
      }, [day]);
      const ok = view?.status === 'ok';
      const items = view?.items || [];
      const compact = folded && items.length > 0;
      const openPopover = Boolean(v10Ui && view && v2Token?.cohortReviewFor === owner && !compact && items.length > 0);
      useEffect(() => {
        if (!openPopover || typeof window === 'undefined') return;
        const onKey = event => { if (event.key === 'Escape') setFolded(true); };
        const onPointerDown = event => {
          const target = event.target;
          if (cardRef.current && target && typeof cardRef.current.contains === 'function') {
            try { if (cardRef.current.contains(target)) return; } catch {}
          }
          if (target?.closest?.('.cohort-review')) return;
          setFolded(true);
        };
        window.addEventListener('keydown', onKey);
        window.addEventListener('pointerdown', onPointerDown, true);
        return () => {
          window.removeEventListener('keydown', onKey);
          window.removeEventListener('pointerdown', onPointerDown, true);
        };
      }, [openPopover]);
      if (!view || v2Token?.cohortReviewFor !== owner) return null;
      const selected = picked?.day === day && picked?.id === activeId;
      const clear = ok && !items.length;
      const partial = !ok;
      const refresh = () => void reader.current?.refresh();
      const action = (text, icon, run, extra = {}) => visButton(text, run, 'review-action', icon, extra);
      function toggle() {
        if (compact) refresh();
        setFolded(!compact);
      }
      function pick(id) {
        void reader.current?.refresh({ id, open() {
          if (active.current !== activeId) return;
          setPicked({ id, day });
          setFolded(true);
          onOpen(id);
        } });
      }
      const message = ok ? '本批暂无待核对客户' : view.status === 'partial'
        ? '进线资料还不完整，暂时无法确认待核对人数。' : '暂时无法读取名单，请稍后重试。';
      if (!v10Ui) return h('section', { className: 'cohort-review' + (compact ? ' compact' : ''), 'aria-label': '上个业务日新客待核对' },
        h('div', { className: 'review-head' },
          h('div', { className: 'review-title' }, visIcon('list-check', 19), '上个业务日新客待核对',
            ok && h('span', { className: 'review-count', 'aria-live': 'polite' }, view.actionable + ' 位')),
          ok && h('span', { className: 'review-meta' },
            Number(day.slice(5, 7)) + ' 月 ' + Number(day.slice(8)) + ' 日批次　截至 ' + clock(view.asOf)),
          compact && selected && !items.some(item => item.customerId === picked.id) &&
            h('span', { className: 'review-note', role: 'status' }, '当前客户已移出待核对名单'),
          h('div', { className: 'review-actions' },
            ok && action('刷新', 'refresh', refresh, { 'aria-label': '刷新名单' }),
            items.length > 0 && action(compact ? selected ? '返回名单' : '展开名单' : '收起',
              compact ? 'chevron-down' : 'chevron-up', toggle, { 'aria-expanded': !compact }))),
        !items.length ? h('div', { className: 'review-message', role: 'status' },
          visIcon(ok ? 'circle-check' : 'info-circle'), message, !ok && action('重试', 'refresh', refresh))
          : !compact && h(Fragment, null,
            h('div', { className: 'review-items' }, (expanded ? items : items.slice(0, 3)).map(item =>
              h('button', { type: 'button', key: item.customerId, className: 'review-person',
                onClick: () => pick(item.customerId), 'aria-label': '查看客户 ' + item.customerName + '，' + reviewReasons[item.reason] },
                h('span', { className: 'review-avatar', 'aria-hidden': true }, Array.from(item.customerName)[0]),
                h('span', { className: 'review-text' }, h('strong', { title: item.customerName }, item.customerName),
                  h('span', null, reviewReasons[item.reason])),
                h('span', { className: 'review-link' }, '查看客户', visIcon('chevron-right', 14))))),
            h('div', { className: 'review-foot' },
              h('span', null, visIcon('info-circle', 14), '仅根据已提交的材料判断。请先核对原记录，避免重复联系。'),
              items.length > 3 && action(expanded ? '只看前 3 位' : '展开其余 ' + (items.length - 3) + ' 位',
                expanded ? 'chevron-up' : 'chevron-down', () => setExpanded(v => !v), { 'aria-expanded': expanded }))));
      const miniAvatars = items.slice(0, 3).map(item => h('i', { key: item.customerId }, Array.from(item.customerName)[0]));
      const ticks = Array.from({ length: 15 }, (_, idx) => h('i', {
        key: idx,
        className: idx === 7 ? 'hot' : idx % 4 === 0 ? 'mid' : undefined,
      }));
      const stateClass = clear ? ' is-clear' : partial ? ' is-partial' : '';
      return h('div', { className: 'cohort-review-sky' },
        h('section', {
          ref: cardRef,
          className: 'cohort-review' + (compact ? ' compact' : '') + stateClass,
          'aria-label': '上个业务日新客待核对',
        },
        h('div', { className: 'review-head' },
          h('div', { className: 'review-title' },
            h('span', { className: 'review-orb', 'aria-hidden': true }),
            '上个业务日新客待核对',
            ok && h('span', { className: 'review-count', 'aria-live': 'polite' }, view.actionable + ' 位')),
          items.length > 0 && h('span', { className: 'review-avatars', 'aria-hidden': true }, ...miniAvatars),
          ok && h('span', { className: 'review-meta' },
            Number(day.slice(5, 7)) + ' 月 ' + Number(day.slice(8)) + ' 日批次 · 截至 ' + clock(view.asOf)),
          compact && selected && !items.some(item => item.customerId === picked.id) &&
            h('span', { className: 'review-note', role: 'status' }, '当前客户已移出待核对名单'),
          !items.length && h('span', { className: 'review-inline-msg', role: 'status' }, message),
          h('div', { className: 'review-actions' },
            ok && action('刷新', 'refresh', refresh, { 'aria-label': '刷新名单' }),
            !ok && action('重试', 'refresh', refresh),
            items.length > 0 && action(compact ? selected ? '返回名单' : '展开名单' : '收起',
              compact ? 'chevron-down' : 'chevron-up', toggle, { 'aria-expanded': !compact }))),
        items.length > 0 && !compact && h('div', { className: 'review-popover' },
          h('div', { className: 'review-items' }, (expanded ? items : items.slice(0, 3)).map(item =>
            h('button', { type: 'button', key: item.customerId, className: 'review-person',
              onClick: () => pick(item.customerId), 'aria-label': '查看客户 ' + item.customerName + '，' + reviewReasons[item.reason] },
              h('span', { className: 'review-avatar', 'aria-hidden': true }, Array.from(item.customerName)[0]),
              h('span', { className: 'review-text' }, h('strong', { title: item.customerName }, item.customerName),
                h('span', null, reviewReasons[item.reason])),
              h('span', { className: 'review-link' }, '查看客户', visIcon('chevron-right', 14))))),
          h('div', { className: 'review-foot' },
            h('span', null, visIcon('info-circle', 14), '仅根据已提交的材料判断。请先核对原记录，避免重复联系。'),
            h('div', { className: 'review-foot-r' },
              h('span', { className: 'review-ruler', 'aria-hidden': true }, ...ticks),
              items.length > 3 && action(expanded ? '只看前 3 位' : '展开其余 ' + (items.length - 3) + ' 位',
                expanded ? 'chevron-up' : 'chevron-down', () => setExpanded(v => !v), { 'aria-expanded': expanded }))))));
    }

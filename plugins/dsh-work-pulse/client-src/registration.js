    function DepartmentPulse({ data, period: boardPeriod, onNavigate }) {
      const members = data?.members || [];
      const metrics = data?.metrics || [];
      const heading = { am: '客户服务与交付', production: '拍剪制作与交付', 'work-pulse': '团队工作概览' }[data?.department] || '部门工作概览';
      function metricCard(m) {
        const active = m.metricId === 'wp.active_seconds';
        return h('div', { key: m.metricId, className: 'bb-mini-stat' },
          h('span', null, m.label || (active ? '有效办公时长' : m.metricId)),
          h('strong', null, active ? hours(m.value) : m.value == null ? '—' : m.value + (m.unit || '')),
          m.note && h('small', null, m.note));
      }
      const sections = data?.sections || [];
      return h('section', { className: 'bb-card' },
        h('div', { className: 'bb-card-head' }, h('h2', null, heading), h('a', { href: '/work-pulse?page=team' }, '团队巡检 ↗')),
        h('div', { className: 'bb-mini-metrics' }, ...metrics.filter(m => !sections.some(s => s.metricIds?.includes(m.metricId))).map(metricCard)),
        ...sections.map(s => h('section', { key: s.sectionId, className: 'bb-card' },
          h('h3', null, s.title || heading), s.subtitle && h('p', { className: 'bb-meta-line' }, s.subtitle),
          s.metricIds?.length > 0 && h('div', { className: 'bb-mini-metrics' }, ...metrics.filter(m => s.metricIds.includes(m.metricId)).map(metricCard)),
          ...(s.rows || []).map((r, i) => h('div', { className: 'bb-list-row', key: r.id || i },
            h('strong', null, String(r.label || r.title || r.name || '')), h('span', null, String(r.summary || r.status || '')),
            r.drilldown && button('查看', () => onNavigate?.(r.drilldown), { className: 'bb-btn-link' }))))),
        members.length ? h('div', { className: 'bb-table-wrap' }, h('table', { className: 'bb-table' },
          h('thead', null, h('tr', null, ...['成员', '专注时长', '工作摘要', '详报'].map(label => h('th', { key: label }, label)))),
          h('tbody', null, ...members.map(m => {
            const a = m.attributes || {};
            return h('tr', { key: m.personId }, h('td', null, m.name || m.displayName), h('td', null, hours(a['wp.active_seconds'])),
              h('td', null, a['wp.headline'] || '—'), h('td', null, reportLink(pulseReportHref(a['wp.report_ref'], m.personId), '详报 ↗') || '—'));
          })))) : h('p', { className: 'bb-meta-line' }, '本期暂无成员工作记录。'),
        ...(data?.focus || []).map(f => h('div', { key: f.id, className: 'bb-list-row' }, h('strong', null, f.name), f.nextAt,
          f.drilldown && button('查看进展', () => onNavigate?.(f.drilldown), { className: 'bb-btn-link' }))),
        ...(data?.alerts || []).map((a, i) => h('div', { key: a.id || i, className: 'bb-list-row' }, h('span', { className: 'bb-dot', 'data-tone': 'orange' }),
          a.label, a.drilldown && button('查看提醒', () => onNavigate?.(a.drilldown), { className: 'bb-btn-link' }))),
        boardPeriod?.from && h('small', null, boardPeriod.from + ' 至 ' + boardPeriod.to));
    }
    function pulseReportHref(ref, personId) {
      if (safeLink(ref)) return ref;
      return typeof ref === 'string' && /^[a-z0-9_-]{1,128}$/i.test(ref) ?
        query('/work-pulse', { report: ref, personId }) : '';
    }
    function registerDepartments() {
      const registry = window.__DSH_BOSS_BOARD__ ||= { _queued: [] };
      const remove = [];
      for (const [id, label] of [['work-pulse', '工作脉搏'], ['am', '客户经理交付'], ['production', '拍剪交付']]) {
        const descriptor = { label, render: DepartmentPulse, requiresSnapshot: true };
        if (registry.registerDepartmentView) remove.push(registry.registerDepartmentView(id, descriptor));
        else {
          const pair = [id, descriptor];
          registry._queued.push(pair);
          remove.push(() => {
            if (registry._queued.includes(pair)) registry._queued.splice(registry._queued.indexOf(pair), 1);
            const live = window.__DSH_BOSS_BOARD__;
            if (live.getDepartmentView?.(id)?.render === descriptor.render) live.unregisterDepartmentView(id);
          });
        }
      }
      return () => remove.forEach(dispose => dispose?.());
    }
    if (options.standalone) return { WorkPulseApp };
    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.effect(registerDepartments);
        ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'work-pulse' }, () => h(WorkPulseApp)));
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'work-pulse', order: 3, label: () => '工作脉搏',
        }, () => icon('pulse')));
        ctx.inject(['layout'], scope => {
          const selectPanel = () => { if (/^#work-pulse(?:\?|$)/.test(window.location.hash)) scope.layout.selectPanel('work-pulse'); };
          queueMicrotask(selectPanel);
          window.addEventListener('hashchange', selectPanel);
          return () => window.removeEventListener('hashchange', selectPanel);
        });
      },
    };
  },
};
const standalone = window[Symbol.for('dsh-work-pulse.standalone-view')];
if (standalone) standalone(bundle.factory);
else window.__ModuleLoader__.load(bundle);
})();

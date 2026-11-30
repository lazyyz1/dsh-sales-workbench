// 老板看板 ·「人事」页签专属前端。
// 数据来自人事快照 v1.1（hr-preflight/archive/boss_board_sections.py 定义的指标、区块与提醒），
// 样式沿用老板看板的 bb-* 类，渲染异常时老板看板会自动隔离并退回默认视图。
(() => {
const bundle = {
  id: 'hr-boss-board-view',
  factory(require) {
    const { createElement: h, Fragment, useMemo, useState } = require('react')

    // ---- 跳转：人事工作台按 URL 参数打开对应页面 -------------------------------------------
    const pages = {
      attendance: '?panel=hr-workbench&attendance=week',
      tasks: '?panel=hr-workbench&tasks=all',
      confirmations: '?panel=hr-workbench&confirmations=1',
      home: '?panel=hr-workbench',
    }
    const pageForCode = code => {
      const head = String(code || '').split('.')[0]
      return head === 'attendance' ? 'attendance' : head === 'tasks' ? 'tasks' : head === 'sync' ? 'confirmations' : 'home'
    }
    const actionForCode = code => ({
      'attendance.absent': '查看考勤', 'attendance.late_repeat': '查看考勤', 'attendance.unregistered': '去登记',
      'tasks.contract': '去续签', 'tasks.probation': '查看待办', 'tasks.overdue': '查看待办',
      'mapping.coverage': '人事工作台',
    })[code] || (String(code).startsWith('sync.') ? '审核中心' : '查看')
    const open = page => { window.location.assign('/' + (pages[page] || pages.home)) }

    // ---- 图标（与老板看板同一套线性图标） ----------------------------------------------------
    const paths = {
      hr: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a3.5 3.5 0 0 1 0 6.74',
      check: 'M20 6 9 17l-5-5',
      clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z',
      grid: 'M3.5 3.5h7v7h-7zM13.5 3.5h7v7h-7zM3.5 13.5h7v7h-7zM13.5 13.5h7v7h-7z',
      arrowUpRight: 'M7 17 17 7M9 7h8v8',
      chevronRight: 'M9 6l6 6-6 6',
      search: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4',
    }
    const Icon = ({ name, size = 15 }) => h('svg', {
      width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 1.8,
      strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true,
    }, h('path', { d: paths[name] || paths.grid }))

    // ---- 小工具 --------------------------------------------------------------------------
    const parts = [
      ['present', '出勤', 'var(--bb-green)'], ['late', '迟到', 'var(--bb-gold)'], ['trip', '出差', 'var(--bb-brand)'],
      ['leave', '请假', 'var(--bb-purple)'], ['absent', '缺勤', 'var(--bb-red)'], ['unregistered', '未登记', 'var(--bb-line-strong)'],
    ]
    const toneColor = { good: 'green', warning: 'orange', danger: 'red', neutral: '' }
    const severityDot = { danger: 'red', warning: 'orange', info: 'blue' }
    const num = value => (value === null || value === undefined ? '—' : value)
    const short = date => String(date || '').slice(5)
    const weekday = date => '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]
    const pill = (text, tone) => h('span', { className: 'bb-pill', 'data-tone': tone || undefined }, text)
    const cardHead = (icon, tone, title, right) => h('div', { className: 'bb-card-head' },
      h('div', { className: 'bb-card-title' },
        h('span', { className: 'bb-icon-tile', 'data-tone': tone || undefined }, h(Icon, { name: icon })),
        h('h2', null, title)),
      right || null)
    const chips = (options, value, onChange, label) => h('div', { className: 'bb-chips', role: 'group', 'aria-label': label },
      ...options.map(([key, text, count]) => h('button', {
        key, type: 'button', className: 'bb-chip', 'aria-pressed': value === key, onClick: () => onChange(key),
      }, text + ' ' + count)))

    const styles = `
      .hrbb-stack{display:flex;gap:2px;border-radius:8px;overflow:hidden;height:26px;background:var(--bb-surface-2)}
      .hrbb-stack span{display:block;height:100%}
      .hrbb-nums{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:8px}
      .hrbb-nums div{display:grid;gap:2px;padding:10px 12px;border-radius:10px;background:var(--bb-surface-2)}
      .hrbb-nums strong{font-size:21px;line-height:1.15}
      .hrbb-nums span{font-size:12px;color:var(--bb-muted)}
      .hrbb-trend{display:grid;grid-auto-flow:column;grid-auto-columns:minmax(0,1fr);gap:10px;align-items:end;height:220px;padding-top:4px}
      .hrbb-col{display:grid;grid-template-rows:1fr auto;gap:6px;justify-items:center;height:100%;font-size:11.5px;color:var(--bb-muted)}
      .hrbb-col-bar{display:flex;flex-direction:column;justify-content:flex-end;gap:2px;width:min(34px,100%);height:100%;border-radius:6px;overflow:hidden}
      .hrbb-col-bar span{display:block}
      .hrbb-legend{display:flex;flex-wrap:wrap;gap:14px;font-size:12px;color:var(--bb-muted)}
      .hrbb-legend i{display:inline-block;width:10px;height:10px;border-radius:3px;margin-right:5px;vertical-align:-1px}
      .hrbb-date{width:44px;flex:none;color:var(--bb-muted);font-size:12.5px}
      .hrbb-foot{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px 16px;padding:0 4px}
      .hrbb-foot>span{display:inline-flex;align-items:center;gap:8px}
      .hrbb-actions{display:flex;justify-content:flex-end}
      .hrbb-banner{padding:10px 14px;border-radius:10px;background:var(--bb-orange-soft);color:var(--bb-orange);font-size:13px}
      .hrbb-cell-zero{color:var(--bb-subtle)}
    `

    // ---- 各区块 --------------------------------------------------------------------------
    function KpiRow({ metric, range, todayRow }) {
      const value = id => metric(id)?.value ?? null
      const rateId = range === 'today' ? 'hr.day.attendance_rate' : 'hr.range.attendance_rate'
      const rate = metric(rateId)
      const net = (value('hr.range.hires') || 0) - (value('hr.range.departures') || 0)
      const absent = value('hr.day.absent') || 0
      const unregistered = value('hr.day.unregistered') || 0
      const pending = value('hr.range.unregistered') || 0
      const contracts = value('hr.upcoming.contract_expiring') || 0
      const probation = value('hr.upcoming.probation_due') || 0
      const period = range === 'today' ? '本月' : range === 'week' ? '本周' : '本月'
      const cards = [
        { key: 'headcount', label: '在职规模', icon: 'hr', tone: 'purple', value: num(value('hr.headcount')), unit: '人',
          sub: (range === 'today' ? '当天' : period) + '入职 ' + (value('hr.range.hires') || 0) + ' · 离职 ' + (value('hr.range.departures') || 0),
          pill: net === 0 ? ['人数持平', ''] : net > 0 ? ['净增 +' + net, 'green'] : ['净减 ' + net, 'orange'],
          title: metric('hr.headcount')?.definition },
        { key: 'rate', label: range === 'today' ? '今日出勤率' : (range === 'week' ? '本周' : '本月') + '平均出勤率',
          icon: 'check', tone: 'green', value: num(rate?.value), unit: rate?.value === null || rate?.value === undefined ? '' : '%',
          sub: range === 'today'
            ? '迟到 ' + (value('hr.day.late') || 0) + ' · 请假 ' + (value('hr.day.leave') || 0) + ' · 出差 ' + (value('hr.day.business_trip') || 0)
            : '迟到 ' + (value('hr.range.late') || 0) + ' 人次 · 请假 ' + (value('hr.range.leave_days') || 0) + ' 人次',
          pill: absent > 0 ? ['缺勤 ' + absent + ' 人', 'red'] : rate?.value === null && range === 'today' ? ['非工作日', ''] : ['无缺勤', 'green'],
          title: rate?.definition },
        { key: 'register', label: '考勤登记', icon: 'clock', tone: unregistered || pending ? 'orange' : 'green',
          value: unregistered, unit: '人未登记', sub: (range === 'today' ? '当天' : period) + '待补 ' + pending + ' 人天',
          pill: unregistered || pending ? ['待补登记', 'orange'] : ['已登记齐', 'green'],
          title: metric('hr.day.unregistered')?.definition },
        { key: 'tasks', label: '人事待办', icon: 'target', tone: 'gold', value: num(value('hr.tasks.open_due')), unit: '项',
          sub: metric('hr.tasks.open_due')?.note || '',
          pill: contracts ? ['合同 30 天内到期 ' + contracts, 'orange'] : probation ? ['30 天内转正 ' + probation, 'blue'] : ['无到期提醒', 'green'],
          title: metric('hr.tasks.open_due')?.definition },
      ]
      return h('section', { className: 'bb-kpi-grid', 'aria-label': '人事核心指标' },
        ...cards.map(card => h('article', { key: card.key, className: 'bb-kpi', title: card.title },
          h('div', { className: 'bb-kpi-top' },
            h('span', { className: 'bb-kpi-label' }, card.label),
            h('span', { className: 'bb-icon-tile', 'data-tone': card.tone }, h(Icon, { name: card.icon, size: 16 }))),
          h('div', { className: 'bb-kpi-value bb-num' }, h('span', null, card.value), card.unit && h('span', { className: 'bb-kpi-unit' }, card.unit)),
          h('div', { className: 'bb-kpi-foot' }, h('span', { className: 'bb-num' }, card.sub), pill(card.pill[0], card.pill[1])))))
    }

    function Distribution({ rows, range }) {
      const legend = h('div', { className: 'hrbb-legend' },
        ...parts.map(([key, label, color]) => h('span', { key }, h('i', { style: { background: color } }), label)))
      const last = rows[rows.length - 1]
      if (!last) return h(Fragment, null, h('div', { className: 'bb-empty-muted' }, '当前周期还没有可统计的日子'), legend)
      if (range === 'today') {
        const total = parts.reduce((sum, [key]) => sum + (last[key] || 0), 0)
        const expected = total - (last.leave || 0)
        return h(Fragment, null,
          total ? h('div', { className: 'hrbb-stack' },
            ...parts.filter(([key]) => last[key]).map(([key, label, color]) =>
              h('span', { key, title: label + ' ' + last[key], style: { flexBasis: (100 * last[key] / total) + '%', background: color } })))
            : h('div', { className: 'bb-empty-muted' }, '今天不是工作日，或在职人员都在休息'),
          h('div', { className: 'hrbb-nums' }, ...parts.map(([key, label, color]) => h('div', { key },
            h('strong', { className: 'bb-num', style: { color: key === 'unregistered' ? 'var(--bb-muted)' : color } }, last[key] || 0),
            h('span', null, label)))),
          h('div', { className: 'bb-meta-line' }, '应出勤 ' + expected + ' 人；休息 ' + (last.offDuty || 0) + ' 人不计入，请假不计为缺勤'),
          legend)
      }
      const days = rows.filter(row => parts.some(([key]) => row[key]))
      const peak = Math.max(1, ...days.map(row => parts.reduce((sum, [key]) => sum + (row[key] || 0), 0)))
      return h(Fragment, null,
        days.length ? h('div', { className: 'hrbb-trend' }, ...days.map(row => {
          const total = parts.reduce((sum, [key]) => sum + (row[key] || 0), 0)
          return h('div', { key: row.date, className: 'hrbb-col', title: row.date + ' · ' + parts.map(([key, label]) => label + ' ' + (row[key] || 0)).join(' · ') },
            h('div', { className: 'hrbb-col-bar' },
              h('span', { style: { flex: peak - total } }),
              ...parts.slice().reverse().filter(([key]) => row[key]).map(([key, , color]) =>
                h('span', { key, style: { flex: row[key], background: color } }))),
            h('span', { className: 'bb-num' }, short(row.date) + ' ' + weekday(row.date)))
        })) : h('div', { className: 'bb-empty-muted' }, '当前周期没有需要出勤的工作日'),
        legend)
    }

    function Radar({ alerts }) {
      const [filter, setFilter] = useState('all')
      const group = alert => alert.category === 'attendance' ? 'people'
        : ['contract', 'probation', 'tasks'].includes(alert.category) ? 'tasks' : 'system'
      const counts = { people: 0, tasks: 0, system: 0 }
      for (const alert of alerts) counts[group(alert)]++
      const shown = alerts.filter(alert => filter === 'all' || group(alert) === filter)
      return h('section', { className: 'bb-card', 'aria-label': '人事关注雷达' },
        cardHead('alert', alerts.length ? 'orange' : 'green', '人事关注雷达'),
        alerts.length > 0 && chips([['all', '全部', alerts.length], ['people', '人员', counts.people],
          ['tasks', '合同与待办', counts.tasks], ['system', '系统', counts.system]], filter, setFilter, '按提醒类型筛选'),
        alerts.length
          ? h('ul', { className: 'bb-list' }, ...shown.map((alert, index) => h('li', { key: alert.id || index, className: 'bb-list-row' },
            h('span', { className: 'bb-dot', 'data-tone': severityDot[alert.severity] || 'orange' }),
            h('div', { className: 'bb-list-main' }, h('span', { className: 'bb-list-title', title: alert.label }, alert.label)),
            h('button', { type: 'button', className: 'bb-btn-link', onClick: () => open(pageForCode(alert.code)) },
              actionForCode(alert.code), h(Icon, { name: 'arrowUpRight', size: 13 })))))
          : h('div', { className: 'bb-empty-ok' }, h(Icon, { name: 'check', size: 16 }), h('span', null, '没有需要你操心的人事事项')))
    }

    function Departments({ rows, subtitle }) {
      const [query, setQuery] = useState('')
      const [onlyIssues, setOnlyIssues] = useState(false)
      const issue = row => row.absent || row.unregistered || row.late
      const shown = rows.filter(row => (!query.trim() || row.department.includes(query.trim())) && (!onlyIssues || issue(row)))
      const cell = (value, tone) => h('td', { className: 'bb-num' },
        value ? (tone ? pill(value, tone) : value) : h('span', { className: 'hrbb-cell-zero' }, 0))
      return h('section', { className: 'bb-card', 'aria-label': '部门出勤明细' },
        cardHead('hr', 'purple', '部门出勤明细', h('div', { className: 'bb-toolbar' },
          h('label', { className: 'bb-search' }, h(Icon, { name: 'search', size: 14 }),
            h('input', { value: query, placeholder: '搜索部门', onChange: event => setQuery(event.target.value) })),
          h('button', { type: 'button', className: 'bb-chip', 'aria-pressed': onlyIssues, onClick: () => setOnlyIssues(v => !v) }, '仅看有异常'))),
        subtitle && h('div', { className: 'bb-meta-line' }, subtitle),
        shown.length
          ? h('div', { className: 'bb-table-wrap' }, h('table', { className: 'bb-table' },
            h('thead', null, h('tr', null, ...['部门', '在职', '出勤', '迟到', '请假', '缺勤', '未登记'].map(text => h('th', { key: text }, text)))),
            h('tbody', null, ...shown.map(row => h('tr', { key: row.department },
              h('td', null, h('span', { className: 'bb-person-cell' },
                h('span', { className: 'bb-dot', 'data-tone': row.absent ? 'red' : issue(row) ? 'orange' : 'green' }), row.department)),
              h('td', { className: 'bb-num' }, row.headcount), h('td', { className: 'bb-num' }, row.present),
              cell(row.late, 'orange'), cell(row.leave), cell(row.absent, 'red'), cell(row.unregistered, 'orange'))))))
          : h('div', { className: 'bb-empty-muted' }, rows.length ? '没有符合筛选条件的部门' : '暂无在职人员'))
    }

    function Milestones({ rows, title }) {
      const [kind, setKind] = useState('all')
      const kinds = [['hire', '入职', 'green'], ['departure', '离职', 'red'], ['probation', '转正', 'blue'], ['contract', '合同', 'orange']]
      const meta = Object.fromEntries(kinds.map(([key, label, tone]) => [key, { label, tone }]))
      const shown = rows.filter(row => kind === 'all' || row.kind === kind)
      return h('section', { className: 'bb-card', 'aria-label': '人员节点' },
        cardHead('clock', 'gold', title || '人员节点 · 未来 30 天'),
        rows.length > 0 && chips([['all', '全部', rows.length], ...kinds.map(([key, label]) =>
          [key, label, rows.filter(row => row.kind === key).length])], kind, setKind, '按节点类型筛选'),
        shown.length
          ? h('ul', { className: 'bb-list' }, ...shown.map((row, index) => h('li', { key: row.kind + row.date + row.name + index },
            h('button', { type: 'button', className: 'bb-focus-btn', onClick: () => open(row.page === 'tasks' ? 'tasks' : 'home') },
              h('span', { className: 'bb-num hrbb-date' }, short(row.date)),
              pill(meta[row.kind]?.label || row.kind, meta[row.kind]?.tone),
              h('span', { className: 'bb-list-main' },
                h('span', { className: 'bb-list-title' }, row.name),
                h('span', { className: 'bb-list-sub' }, row.department)),
              h(Icon, { name: 'chevronRight', size: 14 })))))
          : h('div', { className: 'bb-empty-muted' }, rows.length ? '没有这类节点' : '未来 30 天没有入职、离职、转正或合同到期'))
    }

    // ---- 页签 ----------------------------------------------------------------------------
    function HrBoardView({ range, timezone, data }) {
      const workbenchLink = h('a', { className: 'bb-btn', href: '/hr-workbench', style: { textDecoration: 'none' } },
        '进入人事工作台', h(Icon, { name: 'arrowUpRight', size: 14 }))
      const metrics = useMemo(() => new Map((data?.metrics || []).map(row => [row.metricId, row])), [data])
      const sections = useMemo(() => new Map((data?.sections || []).map(row => [row.sectionId, row])), [data])
      const metric = id => metrics.get(id)
      const daily = sections.get('hr.attendance.daily')?.rows || []
      const departments = sections.get('hr.departments')
      const milestones = sections.get('hr.milestones')
      const coverage = metric('hr.mapping.coverage')
      const clock = data?.watermark
        ? new Intl.DateTimeFormat('zh-CN', { timeZone: timezone || 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).format(new Date(data.watermark))
        : null
      if (!data || ['unconfigured', 'forbidden', 'disabled'].includes(data.status)) {
        return h('section', { className: 'bb-card bb-card-dashed' }, cardHead('hr', 'muted', '人事看板暂不可用', workbenchLink),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } },
            data?.status === 'forbidden' ? '当前账号未开通人事看板权限。' : '人事快照服务尚未接入，请在人事工作台启动快照服务。'))
      }
      return h(Fragment, null,
        h('style', null, styles),
        h('div', { className: 'hrbb-actions' }, workbenchLink),
        data.status === 'delayed' && h('div', { className: 'hrbb-banner', role: 'status' },
          '人事数据暂时取不到，下面显示的是最近一次成功的结果' + (clock ? '（截至 ' + clock + '）' : '')),
        h(KpiRow, { metric, range, todayRow: daily[daily.length - 1] }),
        h('div', { className: 'bb-split-62' },
          h('section', { className: 'bb-card', 'aria-label': '出勤分布' },
            cardHead('grid', '', '出勤分布', h('span', { className: 'bb-meta-line' },
              range === 'today' ? (daily[daily.length - 1]?.date || '') + ' · 按登记状态' : '每日 · 按登记状态')),
            h(Distribution, { rows: daily, range })),
          h(Radar, { alerts: data.alerts || [] })),
        h('div', { className: 'bb-split-64' },
          h(Departments, { rows: departments?.rows || [], subtitle: departments?.subtitle }),
          h(Milestones, { rows: milestones?.rows || [], title: milestones?.title })),
        h('div', { className: 'hrbb-foot bb-meta-line' },
          h('span', null, coverage
            ? '人员映射覆盖 ' + coverage.value + '%（销售战报中未映射的人考勤显示「未知」）'
            : '公司级人事汇总 · 在职 ' + num(metric('hr.headcount')?.value) + ' 人'),
          h('span', null, clock ? '数据截至 ' + clock : '尚无考勤登记')))
    }

    const descriptor = { id: 'hr', label: '人事', order: 20, render: HrBoardView }
    return {
      inject: [],
      apply(ctx) {
        ctx.effect(() => {
          const board = window.__DSH_BOSS_BOARD__
          if (board?.registerDepartmentView) return board.registerDepartmentView('hr', descriptor)
          const queue = window.__DSH_BOSS_BOARD__ = board || { _queued: [] }
          queue._queued = [...(queue._queued || []), ['hr', descriptor]]
          window.dispatchEvent(new CustomEvent('dsh-boss-board:register-view', { detail: descriptor }))
          return () => window.__DSH_BOSS_BOARD__?.unregisterDepartmentView?.('hr')
        }, 'boss board: HR department view')
      },
    }
  },
}
window.__ModuleLoader__.load(bundle)
})()

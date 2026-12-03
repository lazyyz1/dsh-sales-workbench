    function memberReportLink(row) {
      const ref = row.attributes?.['wp.report_ref'];
      if (typeof ref !== 'string' || !/^[\w-]{1,128}$/.test(ref)) return null;
      return '/work-pulse?report=' + encodeURIComponent(ref) + '&personId=' + encodeURIComponent(row.personId);
    }

    function CompanyOverviewView({ board, healthList, timezone, onSelectDepartment, onNavigate }) {
      const departments = (board?.departments || []).filter(d => d.status !== 'forbidden');
      const activeDepts = departments.filter(d => d.status !== 'unconfigured');
      const upcomingDepts = departments.filter(d => d.status === 'unconfigured');
      const activeAlerts = (board?.alerts || []).filter(a => !a.handled);
      const allAlerts = activeAlerts.slice(0, 8);
      const members = board?.members || [];
      const hasAttendance = members.some(m => m.attendance && m.attendance !== 'unknown');
      const hasPulse = members.some(m => m.attributes?.['wp.active_seconds'] != null || m.attributes?.['wp.headline']);

      return h(Fragment, null,
        // Cross-department attention strip
        allAlerts.length > 0
          ? h('section', { className: 'bb-card', 'aria-label': '全公司重点关注' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert', size: 15 })),
                h('h2', null, '跨部门重点关注'),
                h('span', { className: 'bb-pill bb-num', 'data-tone': 'orange' }, activeAlerts.length + ' 项'))),
            h('ul', { className: 'bb-list' }, ...allAlerts.map((a, idx) => {
              const deptObj = departments.find(d => d.department === a.department);
              const who = members.find(m => m.personId === a.personId)?.name;
              return h('li', { key: a.id || a.alertId || idx, className: 'bb-list-row' },
                h('span', { className: 'bb-pill', 'data-tone': a.category === 'sla' ? 'red' : 'orange' }, deptObj?.label || a.department),
                h('span', { className: 'bb-list-main' },
                  h('span', { className: 'bb-list-title' }, (who ? who + ' · ' : '') + (a.label || '') + (a.count ? '（' + a.count + ' 次）' : ''))),
                a.drilldown && h('button', { type: 'button', className: 'bb-btn-link', onClick: () => onNavigate?.(a.drilldown) },
                  '处理', h(Icon, { name: 'arrowUpRight', size: 13 })));
            })))
          : h('div', { className: 'bb-empty-ok' },
            h(Icon, { name: 'check', size: 16 }),
            h('span', null, '各已接入部门当前运行正常，暂无待处理异常')),

        // Bento grid of active departments
        h('div', { className: 'bb-bento-2' },
          ...activeDepts.map(dept => {
            const st = statusMeta[dept.status] || statusMeta.delayed;
            const topMetrics = (dept.metrics || []).filter(m => !m.metricId.includes('.funnel.') || m.metricId.endsWith('.sales')).slice(0, 4);
            return h('section', { key: dept.department, className: 'bb-card' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile' }, h(Icon, { name: deptIconName(dept.department), size: 16 })),
                  h('h2', null, dept.label),
                  h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label)),
                h('button', {
                  type: 'button',
                  className: 'bb-btn-link',
                  onClick: () => onSelectDepartment(dept.department),
                }, '进入' + dept.label + '看板', h(Icon, { name: 'chevronRight', size: 14 }))),
              h('div', { className: 'bb-mini-metrics' },
                ...topMetrics.map(m => h('div', { key: m.metricId, className: 'bb-mini-stat', title: m.definition },
                  h('span', null, m.label),
                  h('strong', { className: 'bb-num' }, m.value === null ? '—' : m.value + (m.unit ? ' ' + m.unit : '')),
                  m.note && h('small', null, m.note)))),
              h('div', { style: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '12px', color: 'var(--bb-subtle)' } },
                h('span', { className: 'bb-num' }, (dept.members?.length || 0) + ' 位成员 · ' + (dept.alerts || []).filter(a => !a.handled).length + ' 项提醒'),
                dept.watermark && h('span', { className: 'bb-num' }, '截至 ' + formatClock(dept.watermark, timezone))));
          }),

          ...upcomingDepts.map(dept => {
            const info = (healthList || []).find(item => item.id === dept.department);
            return h('section', { key: dept.department, className: 'bb-card bb-card-dashed' },
              h('div', { className: 'bb-card-head' },
                h('div', { className: 'bb-card-title' },
                  h('span', { className: 'bb-icon-tile', 'data-tone': 'muted' }, h(Icon, { name: deptIconName(dept.department), size: 16 })),
                  h('h3', null, dept.label),
                  h('span', { className: 'bb-pill' }, '待接入')),
                h('button', {
                  type: 'button',
                  className: 'bb-btn-link',
                  onClick: () => onSelectDepartment(dept.department),
                }, '接入说明', h(Icon, { name: 'chevronRight', size: 14 }))),
              h('p', { className: 'bb-meta-line', style: { margin: 0 } },
                info?.description || '该部门独立插件接入后，将在此自动展示指标摘要并支持切换专属前端页面。'));
          })),

        // Unified company member pulse
        members.length > 0 && h('section', { className: 'bb-card', 'aria-label': '全员工作态汇总' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
              h('h2', null, '全员工作态总表'),
              h('span', { className: 'bb-pill bb-num' }, members.length + ' 人'))),
          h('div', { className: 'bb-table-wrap' },
            h('table', { className: 'bb-table' },
              h('thead', null, h('tr', null,
                h('th', null, '成员'),
                hasAttendance && h('th', null, '今日考勤'),
                h('th', null, '采集在线'),
                h('th', null, '业务动态'),
                hasPulse && h('th', null, '专注时长'),
                hasPulse && h('th', null, '工作摘要'),
                h('th', null, '日报'))),
              h('tbody', null, ...members.map(row => {
                const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                const syncDot = row.deviceOnline === true ? 'green' : row.deviceOnline === false ? 'red' : '';
                const seconds = row.attributes?.['wp.active_seconds'];
                const link = memberReportLink(row);
                return h('tr', { key: row.personId },
                  h('td', null, h('span', { className: 'bb-person-cell' },
                    h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '员')][0]),
                    row.name)),
                  hasAttendance && h('td', null, h('span', { className: 'bb-pill', 'data-tone': att.tone }, att.label)),
                  h('td', null, h('span', { style: { display: 'inline-flex', alignItems: 'center', gap: '6px' } },
                    h('span', { className: 'bb-dot', 'data-tone': syncDot }),
                    row.deviceOnline === true ? '在线' : row.deviceOnline === false ? '离线' : '未装助手')),
                  h('td', { className: 'bb-num' }, row.businessActivity
                    ? '跟进 ' + (row.businessActivity.followed ?? 0) + ' · 电话 ' + (row.businessActivity.phoneCalls ?? 0)
                    : '—'),
                  hasPulse && h('td', { className: 'bb-num' }, Number.isFinite(seconds) ? (seconds / 3600).toFixed(1) + 'h' : '—'),
                  hasPulse && h('td', { title: row.attributes?.['wp.headline'], style: { maxWidth: '32ch', overflow: 'hidden', textOverflow: 'ellipsis' } }, row.attributes?.['wp.headline'] || '—'),
                  h('td', null, h('span', { className: 'bb-pill', 'data-tone': dailyTone(row.daily) }, row.daily || '—'),
                    link && h('a', { href: link, target: '_blank', rel: 'noopener noreferrer', style: { marginLeft: 6 } }, '详报 ↗')));
              }))))));
    }

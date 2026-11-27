    function DepartmentFallbackView({ dept, healthItem, timezone, onNavigate }) {
      const st = statusMeta[dept?.status || healthItem?.status || 'unconfigured'] || statusMeta.unconfigured;
      const id = dept?.department || healthItem?.id || 'department';
      const label = dept?.label || healthItem?.label || id;

      if (!dept || dept.status === 'unconfigured' || dept.status === 'disabled') {
        const snippet = [
          `// 1. 后端实现快照端点: POST /internal/boss-board/v1/departments/${id}/snapshot`,
          `// 2. 前端自由定制本部门看板页面（可选，不写则自动走默认卡片）:`,
          `window.__DSH_BOSS_BOARD__?.registerDepartmentView('${id}', {`,
          `  label: '${label}',`,
          `  render({ range, period, data, onNavigate }) { /* 你的部门专属页面 */ }`,
          `});`,
        ].join('\n');
        return h('section', { className: 'bb-card bb-card-dashed' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': 'muted' }, h(Icon, { name: deptIconName(id), size: 17 })),
              h('h2', null, label + '看板 · ' + st.label)),
            h('span', { className: 'bb-pill' }, '独立插件插槽已就绪')),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } },
            (healthItem?.description ? healthItem.description + '。' : '') +
            '该部门由负责对应业务的同事独立开发维护：接入后端数据接口后将自动展示，并可通过前端插槽完全自定义页面布局。'),
          h('pre', { className: 'bb-code' }, snippet));
      }

      if (dept.status === 'forbidden') {
        return h('section', { className: 'bb-card bb-card-dashed' },
          h('div', { className: 'bb-card-title' },
            h('span', { className: 'bb-icon-tile', 'data-tone': 'muted' }, h(Icon, { name: 'shield', size: 16 })),
            h('h2', null, label + '看板 · 无访问权限')),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } }, '当前账号未开通该部门看板权限。'));
      }

      const metrics = dept.metrics || [];
      const members = dept.members || [];
      const alerts = dept.alerts || [];
      return h(Fragment, null,
        h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile' }, h(Icon, { name: deptIconName(id), size: 16 })),
              h('h2', null, label + '指标总览'),
              h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label)),
            dept.watermark && h('span', { className: 'bb-meta-line bb-num' }, '数据截至 ' + formatTime(dept.watermark, timezone))),
          metrics.length > 0
            ? h('div', { className: 'bb-mini-metrics' },
              ...metrics.map(m => h('div', { key: m.metricId, className: 'bb-mini-stat', title: m.definition },
                h('span', null, m.label || m.metricId),
                h('strong', { className: 'bb-num' }, m.value === null ? '—' : m.value + (m.unit ? ' ' + m.unit : '')),
                (m.note || m.sampleSize > 0) && h('small', null, m.note || ('样本 ' + m.sampleSize)))))
            : h('div', { className: 'bb-empty-muted' }, '当前周期暂无上报指标')),

        alerts.length > 0 && h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert', size: 15 })),
              h('h3', null, '异常与提醒'))),
          h('ul', { className: 'bb-list' }, ...alerts.map((a, idx) =>
            h('li', { key: a.alertId || a.id || idx, className: 'bb-list-row' },
              h('span', { className: 'bb-dot', 'data-tone': a.severity === 'danger' ? 'red' : 'orange' }),
              h('div', { className: 'bb-list-main' }, h('span', { className: 'bb-list-title' }, a.label)),
              a.drilldown && h('button', { type: 'button', className: 'bb-btn-link', onClick: () => onNavigate?.(a.drilldown) },
                '查看', h(Icon, { name: 'arrowUpRight', size: 13 })))))),

        members.length > 0 && h('section', { className: 'bb-card' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile', 'data-tone': 'purple' }, h(Icon, { name: 'hr', size: 15 })),
              h('h3', null, label + '成员状态'),
              h('span', { className: 'bb-pill bb-num' }, members.length + ' 人'))),
          h('div', { className: 'bb-table-wrap' },
            h('table', { className: 'bb-table' },
              h('thead', null, h('tr', null, h('th', null, '成员'), h('th', null, '今日考勤'))),
              h('tbody', null, ...members.map(row => {
                const att = attendanceMeta[row.attendance] || attendanceMeta.unknown;
                return h('tr', { key: row.personId },
                  h('td', null, h('span', { className: 'bb-person-cell' },
                    h('span', { className: 'bb-avatar', 'data-tone': String(avatarTone(row.name)) }, [...(row.name || '员')][0]),
                    row.name || row.personId)),
                  h('td', null, h('span', { className: 'bb-pill', 'data-tone': att.tone }, att.label)));
              }))))));
    }

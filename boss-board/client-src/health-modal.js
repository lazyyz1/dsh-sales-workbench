    function DepartmentHealthModal({ departments, timezone, onClose, onRefresh }) {
      return h('div', {
        className: 'bb-modal-backdrop',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-label': '部门插件接入与健康状态',
        onClick: e => { if (e.target === e.currentTarget) onClose(); },
      },
        h('div', { className: 'bb-modal' },
          h('div', { className: 'bb-card-head' },
            h('div', { className: 'bb-card-title' },
              h('span', { className: 'bb-icon-tile' }, h(Icon, { name: 'plug', size: 16 })),
              h('h2', null, '各部门插件接入状态')),
            h('div', { className: 'bb-controls' },
              h('button', { type: 'button', className: 'bb-btn', onClick: onRefresh }, h(Icon, { name: 'refresh', size: 13 }), '刷新'),
              h('button', { type: 'button', className: 'bb-btn bb-btn-ghost', 'aria-label': '关闭', onClick: onClose }, h(Icon, { name: 'x', size: 15 })))),
          h('p', { className: 'bb-meta-line', style: { margin: 0 } },
            '老板看板通过标准快照契约（Boss Board v1）聚合各独立部门插件。任一部门超时或故障均自动降级，不影响其他部门。'),
          h('div', { style: { display: 'grid', gap: '8px' } },
            ...(departments || []).map(item => {
              const st = statusMeta[item.status] || statusMeta.unconfigured;
              const customUi = Boolean(viewRegistry.getDepartmentView(item.id));
              return h('div', { key: item.id, className: 'bb-health-item' },
                h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 } },
                  h('span', { className: 'bb-icon-tile', 'data-tone': st.tone || 'muted' }, h(Icon, { name: deptIconName(item.id), size: 15 })),
                  h('div', { style: { display: 'grid', gap: '2px' } },
                    h('strong', { style: { fontSize: '13.5px' } }, item.label,
                      customUi && h('span', { className: 'bb-pill', 'data-tone': 'blue', style: { marginLeft: '6px' } }, '自定义前端')),
                    h('span', { className: 'bb-meta-line bb-num' },
                      item.watermark ? '水位 ' + formatTime(item.watermark, timezone) : (item.description || '按标准契约接入')))),
                h('div', { style: { display: 'grid', justifyItems: 'end', gap: '4px' } },
                  h('span', { className: 'bb-pill', 'data-tone': st.tone }, st.label),
                  item.latencyMs != null && h('span', { className: 'bb-meta-line bb-num' },
                    item.latencyMs + ' ms' + (item.cacheAgeMs != null ? ' · 缓存 ' + Math.round(item.cacheAgeMs / 1000) + 's' : ''))));
            }))));
    }

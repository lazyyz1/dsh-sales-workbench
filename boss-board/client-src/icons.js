    const iconPaths = {
      dashboard: 'M3.5 3.5h7v7h-7zM13.5 3.5h7v7h-7zM3.5 13.5h7v7h-7zM13.5 13.5h7v7h-7z',
      sales: 'M4 19V10M10 19V5M16 19v-7M22 19H2',
      hr: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM22 21v-2a4 4 0 0 0-3-3.87M16 3.13a3.5 3.5 0 0 1 0 6.74',
      am: 'M12 21s-7-4.5-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 11c0 5.5-7 10-7 10z',
      production: 'M4 6h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1zM10 9.5l5 2.5-5 2.5v-5z',
      overview: 'M3 5h8v6H3zM13 5h8v4h-8zM13 11h8v8h-8zM3 13h8v6H3z',
      refresh: 'M20 11a8 8 0 1 0 2 5.3M20 4v7h-7',
      plug: 'M9 3.5v5M15 3.5v5M6.5 8.5h11V12a5.5 5.5 0 0 1-11 0zM12 17.5v3',
      mic: 'M9 6a3 3 0 0 1 6 0v6a3 3 0 0 1-6 0zM5 11v1a7 7 0 0 0 14 0v-1M12 19v3',
      stop: 'M7 5h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z',
      alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18.2A2 2 0 0 0 3.5 21h17a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0z',
      check: 'M20 6 9 17l-5-5',
      clock: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2',
      wallet: 'M4 7.5h15.5v11H4zM4 7.5l11-3v3M16 13h.5',
      zap: 'M13 3 5 13.5h6L10 21l8-10.5h-6z',
      target: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 16.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM12 12.5v-1',
      arrowUpRight: 'M7 17 17 7M9 7h8v8',
      search: 'M17 11a6 6 0 1 1-12 0 6 6 0 0 1 12 0zm3 9-4-4',
      chevronRight: 'M9 6l6 6-6 6',
      panelLeft: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 4v16m7-11-3 3 3 3',
      panelRight: 'M4 4h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1ZM9 4v16m4-11 3 3-3 3',
      checklist: 'M9 6h12M9 12h12M9 18h12M3 6l1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2',
      x: 'M18 6 6 18M6 6l12 12',
      shield: 'M12 3.5l7.5 3v5.5c0 4.5-3.2 7.6-7.5 8.5-4.3-.9-7.5-4-7.5-8.5V6.5zM9 12l2 2 4-4',
      lock: 'M6 11h12a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-6a2 2 0 0 1 2-2zm2 0V8a4 4 0 1 1 8 0v3',
      funnel: 'M3 5h18l-7 8v5l-4 2v-7L3 5z',
      sun: 'M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 3v2M12 19v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M3 12h2M19 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4',
      moon: 'M20 14.5A8 8 0 0 1 9.5 4a8.2 8.2 0 1 0 10.5 10.5z',
    };

    const Icon = ({ name, size = 16, className = '' }) => h('svg', {
      width: size,
      height: size,
      viewBox: '0 0 24 24',
      fill: 'none',
      stroke: 'currentColor',
      strokeWidth: 1.7,
      strokeLinecap: 'round',
      strokeLinejoin: 'round',
      className: className || undefined,
      'aria-hidden': true,
    }, h('path', { d: iconPaths[name] || iconPaths.dashboard }));

    const SidebarIcon = props => h(Icon, { name: 'dashboard', size: props?.size || 16 });

    const formatTime = (value, timezone = 'Asia/Shanghai') => {
      if (!value) return '—';
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) return '—';
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(new Date(ms));
    };

    const formatClock = (value, timezone = 'Asia/Shanghai') => {
      if (!value) return '—';
      const ms = Date.parse(value);
      if (!Number.isFinite(ms)) return '—';
      return new Intl.DateTimeFormat('zh-CN', {
        timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
      }).format(new Date(ms));
    };

    const statusMeta = {
      ok: { label: '运行正常', tone: 'green' },
      delayed: { label: '数据延迟', tone: 'orange' },
      unconfigured: { label: '待接入', tone: '' },
      disabled: { label: '已停用', tone: '' },
      forbidden: { label: '无权限', tone: '' },
    };

    const attendanceMeta = {
      present: { label: '出勤', tone: 'green' },
      late: { label: '迟到', tone: 'orange' },
      absent: { label: '缺勤', tone: 'red' },
      leave: { label: '请假', tone: 'blue' },
      'off-duty': { label: '休息', tone: '' },
      unknown: { label: '未知', tone: '' },
    };

    // Pluggable per-department frontend view registry:
    // Any department plugin (HR, AM, Production, etc.) can register its own React renderer
    // via window.__DSH_BOSS_BOARD__.registerDepartmentView(id, { label, order, render })
    // without touching Boss Board shell or Sales view code.
    const viewRegistry = (() => {
      const views = new Map();
      const listeners = new Set();
      const emit = () => { for (const fn of listeners) fn(); };
      const api = {
        registerDepartmentView(id, descriptor) {
          if (typeof id !== 'string' || !id || typeof descriptor?.render !== 'function') return () => {};
          views.set(id, { id, ...descriptor });
          emit();
          return () => {
            if (views.get(id)?.render === descriptor.render) {
              views.delete(id);
              emit();
            }
          };
        },
        unregisterDepartmentView(id) {
          if (views.delete(id)) emit();
        },
        getDepartmentView(id) {
          return views.get(id) || null;
        },
        listDepartmentViews() {
          return [...views.values()];
        },
        subscribe(fn) {
          listeners.add(fn);
          return () => listeners.delete(fn);
        },
      };
      if (typeof window !== 'undefined') {
        const existing = window.__DSH_BOSS_BOARD__;
        if (existing?._queued) {
          for (const [id, desc] of existing._queued) api.registerDepartmentView(id, desc);
        }
        window.__DSH_BOSS_BOARD__ = api;
        window.addEventListener('dsh-boss-board:register-view', event => {
          const detail = event?.detail;
          if (detail?.id && typeof detail?.render === 'function') {
            api.registerDepartmentView(detail.id, detail);
          }
        });
      }
      return api;
    })();

    class DepartmentErrorBoundary extends Component {
      constructor(props) {
        super(props);
        this.state = { crashed: false, message: '' };
      }
      static getDerivedStateFromError(error) {
        return { crashed: true, message: error?.message || '部门视图渲染异常' };
      }
      componentDidUpdate(prevProps) {
        if (prevProps.resetKey !== this.props.resetKey && this.state.crashed) {
          this.setState({ crashed: false, message: '' });
        }
      }
      render() {
        if (this.state.crashed) {
          return h('section', { className: 'bb-card bb-card-dashed', role: 'alert' },
            h('div', { className: 'bb-card-head' },
              h('div', { className: 'bb-card-title' },
                h('span', { className: 'bb-icon-tile', 'data-tone': 'orange' }, h(Icon, { name: 'alert' })),
                h('h3', null, (this.props.label || '部门') + '自定义前端视图发生异常（已自动隔离）')),
              h('button', {
                type: 'button',
                className: 'bb-btn',
                onClick: () => this.props.onFallback?.(),
              }, '改用默认视图')),
            h('p', { className: 'bb-meta-line', style: { margin: 0 } },
              '不影响老板看板与其他部门。错误信息：' + this.state.message));
        }
        return this.props.children;
      }
    }

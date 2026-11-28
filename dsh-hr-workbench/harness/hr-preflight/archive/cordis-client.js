window.__ModuleLoader__.load({
  id: 'hr-employee-archive',
  factory(require) {
    const { createElement } = require('react')
    const { IconArchiveOutlineRegular } = require('@deepseek-ai/dsh-client-ui-primitives')
    const panelId = 'hr-employee-archive'
    const locale = 'hrEmployeeArchive'
    const en = { title: 'HR workbench (legacy)' }
    const zh = { title: '人事工作台（旧版）' }

    function EmployeeArchivePanel({ t }) {
      const employee = new URLSearchParams(window.location.search).get('employee')
      const src = employee && /^[A-Za-z0-9_-]+$/.test(employee)
        ? `/hr-archive/employees/${employee}` : '/hr-archive/'
      return createElement('iframe', {
        title: t('title'),
        src,
        style: { flex: '1 1 0', width: '100%', minHeight: 0, border: 0, colorScheme: 'light dark' },
      })
    }

    function EmployeeArchiveIcon({ size }) {
      return createElement(IconArchiveOutlineRegular, { size })
    }

    return {
      inject: ['slots', 'locale', 'layout'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(locale, { en, zh }), 'employee archive: labels')
        const t = ctx.locale.bind(locale)
        ctx.slots.inject('main', function* () {
          yield ctx.slots.register({ name: 'main', key: panelId, locale }, EmployeeArchivePanel)
          if (new URLSearchParams(window.location.search).get('panel') === panelId) {
            ctx.layout.selectPanel(panelId)
          }
        })
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: panelId, order: 15, locale, label: () => t('title'),
        }, EmployeeArchiveIcon))
      },
    }
  },
})

const safeRef = value => typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  !/[\r\n\t\\]/.test(value) && !value.includes('..') && !value.startsWith('//');

const targets = new Map([
  ['work-pulse.report', {
    department: 'work-pulse',
    build: ref => safeRef(ref) && /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(ref) ? {
      webHref: '/work-pulse?report=' + encodeURIComponent(ref),
      harnessHash: '#work-pulse?report=' + encodeURIComponent(ref),
    } : null,
  }],
  ['sales.workbench', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team', harnessHash: '#sales-mine' }),
  }],
  ['sales.customer', {
    department: 'sales',
    build: ref => safeRef(ref) ? {
      webHref: '/sales/team?customer=' + encodeURIComponent(ref),
      harnessHash: '#sales-mine?customer=' + encodeURIComponent(ref),
    } : null,
  }],
  ['sales.quality', {
    department: 'sales',
    build: ref => safeRef(ref) ? {
      webHref: '/sales/team?quality=' + encodeURIComponent(ref),
      harnessHash: '#sales-mine?quality=' + encodeURIComponent(ref),
    } : {
      webHref: '/sales/team#sales-settings',
      harnessHash: '#sales-settings',
    },
  }],
  ['sales.daily', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team#sales-reports', harnessHash: '#sales-reports' }),
  }],
  ['sales.team', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team#sales-team', harnessHash: '#sales-team' }),
  }],
  ['sales.first-response', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team#sales-mine', harnessHash: '#sales-mine' }),
  }],
  ['sales.device', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team?collector=1', harnessHash: '#sales-settings' }),
  }],
  ['hr.attendance', {
    department: 'hr',
    build: ref => safeRef(ref) ? {
      webHref: '/hr?attendance=' + encodeURIComponent(ref),
      harnessHash: '#hr?attendance=' + encodeURIComponent(ref),
    } : { webHref: '/hr', harnessHash: '#hr' },
  }],
]);

export function resolveDrilldown(drilldown, expectedDepartment) {
  if (!drilldown || typeof drilldown !== 'object') return null;
  const spec = targets.get(drilldown.target);
  const pulseDepartment = drilldown.target === 'work-pulse.report' && ['am', 'production'].includes(expectedDepartment);
  if (!spec || (expectedDepartment && spec.department !== expectedDepartment && !pulseDepartment)) return null;
  const built = spec.build(drilldown.ref);
  if (!built) return null;
  if (!built.webHref.startsWith('/') || built.webHref.startsWith('//') || built.webHref.includes('\\')) return null;
  return { target: drilldown.target, ...(drilldown.ref && { ref: drilldown.ref }), ...built };
}

export function listDrilldownTargets() {
  return [...targets.keys()];
}

export const safeDrilldownRef = value => typeof value === 'string' && value.length > 0 && value.length <= 128 &&
  !/[\x00-\x1f\x7f-\x9f\\]/.test(value) && !value.includes('..') && !value.startsWith('//');

export const salesDrilldownTargets = new Map([
  ['sales.workbench', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team', harnessHash: '#sales-mine' }),
  }],
  ['sales.customer', {
    department: 'sales',
    build: ref => safeDrilldownRef(ref) ? {
      webHref: '/sales/team?customer=' + encodeURIComponent(ref),
      harnessHash: '#sales-mine?customer=' + encodeURIComponent(ref),
    } : null,
  }],
  ['sales.quality', {
    department: 'sales',
    build: ref => safeDrilldownRef(ref) ? {
      webHref: '/sales/team?quality=' + encodeURIComponent(ref),
      harnessHash: '#sales-mine?quality=' + encodeURIComponent(ref),
    } : {
      webHref: '/sales/team#sales-settings',
      harnessHash: '#sales-settings',
    },
  }],
  ['sales.redline', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team#sales-redline', harnessHash: '#sales-redline' }),
  }],
  ['sales.daily', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team#sales-reports', harnessHash: '#sales-reports' }),
  }],
  ['sales.team', {
    department: 'sales',
    build: () => ({ webHref: '/sales/team#sales-team', harnessHash: '#sales-team' }),
  }],
]);

export function resolveSalesDrilldown(drilldown, expectedDepartment) {
  if (!drilldown || typeof drilldown !== 'object' || (expectedDepartment && expectedDepartment !== 'sales')) return null;
  const { target, ref } = drilldown;
  const built = salesDrilldownTargets.get(target)?.build(ref);
  if (!built || !built.webHref.startsWith('/') || built.webHref.startsWith('//') || built.webHref.includes('\\')) return null;
  return { target, ...(ref && { ref }), ...built };
}

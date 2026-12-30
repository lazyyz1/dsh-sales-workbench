import { salesDrilldownTargets, resolveSalesDrilldown } from '../sales-inbox/modules/shared/drilldowns.mjs';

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
  if (salesDrilldownTargets.has(drilldown.target)) return resolveSalesDrilldown(drilldown, expectedDepartment);
  const spec = targets.get(drilldown.target);
  const pulseDepartment = drilldown.target === 'work-pulse.report' && ['am', 'production'].includes(expectedDepartment);
  if (!spec || (expectedDepartment && spec.department !== expectedDepartment && !pulseDepartment)) return null;
  const built = spec.build(drilldown.ref);
  if (!built) return null;
  if (!built.webHref.startsWith('/') || built.webHref.startsWith('//') || built.webHref.includes('\\')) return null;
  return { target: drilldown.target, ...(drilldown.ref && { ref: drilldown.ref }), ...built };
}

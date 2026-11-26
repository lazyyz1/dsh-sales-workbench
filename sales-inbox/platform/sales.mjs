import { roleBindings } from './authorization.mjs';
import { platformVersion } from './registry.mjs';

export function salesManifest(routes, specs, bossBoardProvider = null) {
  const defaultRoleBindings = Object.fromEntries(Object.entries(roleBindings).filter(([role]) =>
    !['am_rep', 'production_rep'].includes(role)));
  return {
    id: 'sales', name: '销售工作台', version: '1.0.0', compatPlatformVersion: platformVersion,
    lifecycle: { healthCheck: () => ({ status: 'ready' }) }, migrations: [], storageScope: 'sales',
    permissions: [...new Set(Object.values(defaultRoleBindings).flatMap(binding => binding.permissions))],
    defaultRoleBindings,
    navItems: [{ id: 'sales', href: '/sales/team', title: '销售工作台', permission: 'customers:read' }],
    routes: specs.map(spec => ({ ...spec, compatibility: true, fetch: routes.get(spec.path) })),
    events: { publishes: ['sales.customer-transferred'], subscribes: {} },
    bossBoardProvider,
  };
}

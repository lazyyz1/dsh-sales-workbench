import { can } from './authorization.mjs';
import { createOutbox } from './outbox.mjs';
import { reply } from '../core/http.mjs';
import { bossBoardPath, bossSalesPath } from './boss-board.mjs';

export const platformVersion = '1.0.0';
const idPattern = /^[a-z][a-z0-9-]*$/;

export function createPlatformRegistry({ storage, manifests, now }) {
  const outbox = createOutbox(storage, { now });
  const modules = new Map();
  const routes = new Map();
  const initialized = new Set();
  const started = new Set();

  for (const manifest of manifests) {
    const { id, name, version, compatPlatformVersion, storageScope } = manifest;
    if (!idPattern.test(id || '') || !name || !/^\d+\.\d+\.\d+$/.test(version || '') ||
        compatPlatformVersion !== platformVersion || storageScope !== id || modules.has(id)) {
      throw new Error('Invalid or incompatible platform manifest: ' + id);
    }
    modules.set(id, manifest);
    for (const route of manifest.routes ?? []) {
      if ((!route.path.startsWith('/api/' + id + '/') &&
          !(id === 'sales' && route.compatibility && (/^\/sales(?:\/|$)/.test(route.path) ||
            [bossBoardPath, bossSalesPath].includes(route.path)))) ||
          (route.compatibility && id !== 'sales') || routes.has(route.path) || typeof route.fetch !== 'function' ||
          (!route.compatibility && !manifest.permissions?.includes(route.permission))) {
        throw new Error('Invalid plugin route: ' + route.path);
      }
      routes.set(route.path, { ...route, plugin: id });
    }
  }
  for (const manifest of modules.values()) {
    for (const topic of manifest.events?.publishes ?? []) {
      if (!topic.startsWith(manifest.id + '.')) throw new Error('Invalid plugin event: ' + topic);
    }
    for (const [topic, handler] of Object.entries(manifest.events?.subscribes ?? {})) {
      if (typeof handler !== 'function' || !modules.get(topic.split('.')[0])?.events?.publishes?.includes(topic)) {
        throw new Error('Unregistered plugin event: ' + topic);
      }
    }
  }
  function context(manifest) {
    return Object.freeze({
      storage: Object.freeze({ doc(name) {
        if (!idPattern.test(name || '')) throw new Error('Invalid plugin document namespace');
        return storage.doc('plugin:' + manifest.storageScope + ':' + name);
      }, transaction: storage.transaction }),
      publish(topic, dedupeKey, payload) {
        if (!manifest.events?.publishes?.includes(topic)) throw new Error('Plugin cannot publish ' + topic);
        const subscribers = [...modules.values()].filter(item => Object.hasOwn(item.events?.subscribes ?? {}, topic)).map(item => item.id);
        return outbox.publish(manifest.id, topic, dedupeKey, payload, subscribers);
      },
    });
  }
  const contexts = new Map([...modules].map(([id, manifest]) => [id, context(manifest)]));
  function init() {
    if (storage.readOnly) return;
    outbox.init();
    for (const [id, manifest] of modules) {
      if (initialized.has(id)) continue;
      const scope = contexts.get(id);
      for (const { id: migrationId, up } of manifest.migrations ?? []) {
        const migrations = scope.storage.doc('migrations');
        storage.transaction(() => {
          if (migrations.get(migrationId)) return;
          const result = up(scope);
          if (result?.then) throw new TypeError('Platform migrations must be synchronous');
          migrations.set(migrationId, true);
        });
      }
      if (manifest.lifecycle?.init?.(scope)?.then) throw new TypeError('Platform init must be synchronous');
      initialized.add(id);
    }
  }
  async function start() {
    init();
    for (const id of initialized) {
      if (started.has(id)) continue;
      started.add(id);
      await modules.get(id).lifecycle?.start?.(contexts.get(id));
    }
  }
  async function stop() {
    const errors = [];
    for (const id of [...started].reverse()) {
      started.delete(id);
      try { await modules.get(id).lifecycle?.stop?.(contexts.get(id)); } catch (error) { errors.push(error); }
    }
    if (errors.length) throw new AggregateError(errors, 'Platform plugins failed to stop');
  }
  const permitted = (manifest, actor, permission) => can(actor, permission) || actor?.roles?.some(role => {
    if (!Object.hasOwn(manifest.defaultRoleBindings ?? {}, role)) return false;
    const binding = manifest.defaultRoleBindings[role];
    return (binding.permissions ?? binding).includes(permission);
  });
  function dispatch(path, request, actor) {
    const route = routes.get(path);
    if (!route) return reply(404, { error: '找不到此操作' });
    if (request && route.methods && !route.methods.includes(request.method)) return reply(405, { error: '操作方式不支持' });
    if (!route.compatibility && !permitted(modules.get(route.plugin), actor, route.permission)) return reply(403, { error: '没有模块访问权限' });
    return route.fetch(request, contexts.get(route.plugin), actor);
  }
  return { init, start, stop, dispatch, context: id => contexts.get(id), outbox,
    bossBoardDepartments: () => [...modules.values()].filter(module => module.bossBoardProvider).map(module => module.id),
    async bossBoardData(id, query, actor) {
      const module = modules.get(id);
      const provider = module?.bossBoardProvider;
      if (!can(actor, 'boss:board') || provider?.permission && !permitted(module, actor, provider.permission)) return { status: 'forbidden' };
      if (!provider) return { status: 'unconfigured' };
      if (provider.schemaVersion !== 1 || typeof provider.read !== 'function') return { status: 'delayed' };
      const signal = AbortSignal.timeout(1500);
      return new Promise((resolve, reject) => {
        const timedOut = () => resolve({ status: 'delayed' });
        signal.addEventListener('abort', timedOut, { once: true });
        Promise.resolve().then(() => provider.read(query, contexts.get(id), signal, id === 'sales' ? actor : undefined)).then(resolve, reject)
          .finally(() => signal.removeEventListener('abort', timedOut));
      });
    },
    hasSubscribers: [...modules.values()].some(manifest => Object.keys(manifest.events?.subscribes ?? {}).length),
    health: () => Object.fromEntries([...modules].map(([id, manifest]) =>
      [id, { started: started.has(id), ...manifest.lifecycle?.healthCheck?.(contexts.get(id)) }])),
    drain: stopped => outbox.drain((id, topic) => {
      const handler = modules.get(id)?.events?.subscribes?.[topic];
      return handler && (event => handler(event, contexts.get(id)));
    }, stopped),
    navItems: actor => [...modules.values()].flatMap(module =>
      (module.navItems ?? []).filter(item => permitted(module, actor, item.permission))),
  };
}

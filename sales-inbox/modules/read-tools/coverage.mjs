const states = new Set(['ok', 'partial', 'unavailable', 'disabled']);

export function coverageFor(sources, state = 'unavailable') {
  if (!states.has(state)) throw new TypeError();
  return Object.fromEntries(sources.map(source => [source, state]));
}

// Only the tool-specific projector constructs data. Never spread a reader result into this envelope.
export function envelope({ id, metricVersion }, context, { status, coverage, data, caveats = [] }) {
  if (!['ok', 'partial', 'unavailable'].includes(status) ||
      !Object.values(coverage).every(state => states.has(state))) throw new TypeError();
  return {
    schemaVersion: 1, tool: id, metricVersion, asOf: context.asOf, timezone: context.profile.timezone,
    status, scope: { level: context.scopeLevel, scopeVersion: context.scopeVersion }, coverage,
    semantics: { businessCutoff: '22:00', modelCalls: 0, noRawContent: true,
      caveats: ['未上传材料不代表销售未联系，仅反映系统已入档证据。', ...caveats] },
    data,
  };
}

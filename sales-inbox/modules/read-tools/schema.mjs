import { validBusinessDate } from '../../business-clock.mjs';
import { invalid } from '../mobile-api/shared.mjs';
import { READ_TOOLS } from './registry.mjs';

function check(value, rule) {
  if (rule.type === 'array') {
    if (!Array.isArray(value) || value.length < rule.minItems || value.length > rule.maxItems ||
        new Set(value).size !== value.length) throw invalid();
    return Array.from(value, item => check(item, rule.items));
  }
  if (typeof value !== rule.type || (rule.enum && !rule.enum.includes(value)) ||
      (rule.pattern && !new RegExp(rule.pattern).test(value))) throw invalid();
  if (rule.format === 'date' && !validBusinessDate(value)) throw invalid();
  return value;
}

export function validateArgs(tool, body) {
  const schema = READ_TOOLS.find(item => item.id === tool)?.inputSchema;
  if (!schema || !body || typeof body !== 'object' || Object.getPrototypeOf(body) !== Object.prototype) throw invalid();
  const args = {};
  for (const key of Reflect.ownKeys(body)) {
    if (!Object.hasOwn(schema.properties, key)) throw invalid();
    const field = Object.getOwnPropertyDescriptor(body, key);
    if (!field.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    args[key] = check(field.value, schema.properties[key]);
  }
  for (const [key, rule] of Object.entries(schema.properties)) {
    if (!Object.hasOwn(args, key) && Object.hasOwn(rule, 'default')) args[key] = rule.default;
  }
  if (tool === 'sales.cohort.v1') {
    const { from, to, date } = args;
    if (!!from !== !!to || (from && (date || from > to || Date.parse(to) - Date.parse(from) > 30 * 86400000))) throw invalid();
  }
  return args;
}

// These constraints depend on live authority and the last completed business date.
export function validateScopeArgs(tool, args, { scopeLevel, businessDate }) {
  if (tool !== 'sales.cohort.v1') return;
  if (scopeLevel !== 'TEAM' && (args.from || args.includeTeamBreakdown ||
      (args.date && args.date !== businessDate))) throw invalid();
  if ((args.date ?? args.to) > businessDate) throw invalid();
}

import { can } from '../../platform/authorization.mjs';
import { invalid } from '../mobile-api/shared.mjs';
import { bossCohortEnabled } from '../merge/auto-filing-policy.mjs';
import { READ_TOOLS } from '../read-tools/registry.mjs';
import { validateArgs, validateSchemaArgs } from '../read-tools/schema.mjs';
import { envelope } from '../read-tools/coverage.mjs';
import { forbidden } from '../read-tools/scope.mjs';
import { executeReadTool, runBossAllReadSnapshot } from '../read-tools/executor.mjs';
import { isBrainGrant } from './auth.mjs';
import { bossDirectivesEnabled, feishuBossDirectivesEnabled } from './policy.mjs';
import { directivesStatus } from '../directives/tools/directives-status.mjs';
import { directivesDraft } from '../directives/tools/directives-draft.mjs';
import { salesRoster } from './tools/sales-roster.mjs';
import { salesCustomersSearch } from './tools/sales-customers-search.mjs';

const descriptions = {
  'sales.summary.v1':'今日、本周或本月销售汇总，可按销售或工作号分组。预约等阶段为当前库存，不能推算期间预约或诊断次数。工作号只含部分指标，缺失值为 null。',
  'sales.cohort.v1':'仅上个完整业务日的企微同批，按北京时间 22 点切日，全公司去重，按当前证据重算有依据、时间待核、仅尝试、暂无依据。不支持区间或分组，未上传不代表未联系。',
  'sales.focusCustomers.v1':'当前 S/A 管道总量、阶段分布、逾期、近七天截图提示及按销售汇总。截图提示不等于未联系，不含客户名单。',
  'sales.workItems.v1':'当前待核材料、计划、同批核对、归属与进线、红线风险等事项计数，可按销售分组。不是历史流水，各类不可直接相加去重。',
};

const functionName = /^[A-Za-z0-9_-]{1,64}$/;
const modelName = id => id.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replaceAll('.', '_').toLowerCase();
const prohibited = /(?:^|[_.-])(?:confirm|cancel|complete|send|write|dispatch|delete|update)(?:$|[_.-])/i;
const unsafe = new Set(['teamId', '__proto__', 'constructor', 'prototype']);

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const item of Object.values(value)) freeze(item);
    Object.freeze(value);
  }
  return value;
}

// V1 schemas contain only scalar fields and arrays of scalars. Inspect own
// descriptors first so a getter, sparse array or prototype cannot supply args.
function checkInput(value, depth = 0) {
  if (value === null || typeof value !== 'object') {
    if (!depth || !['boolean','number','string'].includes(typeof value)) throw invalid();
    return;
  }
  const array = Array.isArray(value);
  if (depth > 1 || (depth === 0 ? array : !array) ||
      Object.getPrototypeOf(value) !== (array ? Array.prototype : Object.prototype)) throw invalid();
  const keys = Reflect.ownKeys(value);
  if (array && keys.length !== value.length + 1) throw invalid();
  for (const key of keys) {
    if (array && key === 'length') continue;
    if (typeof key !== 'string' || unsafe.has(key) || (array && !/^(0|[1-9]\d*)$/.test(key))) throw invalid();
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field.enumerable || !Object.hasOwn(field, 'value')) throw invalid();
    checkInput(field.value, depth + 1);
  }
}

function metadata(department, entry) {
  const { id, title, description, kind, permission, sensitivity, metricVersion = id, execute } = entry;
  const modelToolName = entry.modelToolName ?? modelName(id);
  const inputSchema = structuredClone(entry.inputSchema);
  if (!id.startsWith(department + '.') || !/^[\w.-]+$/.test(id) ||
      (entry.department && entry.department !== department) ||
      typeof modelToolName !== 'string' || !functionName.test(modelToolName) ||
      [id, modelToolName].some(name => prohibited.test(modelName(name))) ||
      !/^(?:boss:board|[a-z_-]+:board:read)$/.test(permission) ||
      !['read','draft'].includes(kind) || ![title, description, permission, sensitivity, metricVersion]
        .every(s => typeof s === 'string' && s.trim()) ||
      typeof execute !== 'function' || execute.constructor.name !== 'Function' ||
      inputSchema?.type !== 'object' || inputSchema.additionalProperties !== false || !inputSchema.properties ||
      (entry.scopes && (entry.scopes.length !== 1 || entry.scopes[0] !== 'ALL')))
    throw new TypeError('工具注册不符合大脑工具契约');
  delete inputSchema.properties.teamId;
  if (Object.keys(inputSchema.properties).some(key => unsafe.has(key)) ||
      JSON.stringify(inputSchema).includes('"teamId"')) throw new TypeError('工具参数不合法');
  return freeze({ id, modelToolName, department, title, description, kind, permission,
    scopes:['ALL'], sensitivity, metricVersion, inputSchema });
}

export function createBrainToolRegistry(deps) {
  const entries = new Map(), lookup = new Map();
  const readOnly = actor => actor?.readOnlyChannel === true || !(actor?.channel === 'web' ||
    (actor?.channel === 'feishu_dm' && actor.directivesDraftAllowed === true &&
      feishuBossDirectivesEnabled(deps.sourceEnv,actor.personId)));

  function register(department, tools, adapt = entry => entry.execute) {
    if (!/^[a-z][a-z0-9_-]*$/.test(department) || !Array.isArray(tools) || !tools.length)
      throw new TypeError('部门工具配置无效');
    const names = new Set(lookup.keys());
    const pending = tools.map(entry => {
      const meta = metadata(department, entry);
      for (const key of [meta.id, meta.modelToolName]) {
        if (names.has(key)) throw new TypeError('重复的工具名称');
        names.add(key);
      }
      return { meta, execute:adapt(entry, meta) };
    });
    for (const { meta, execute } of pending) {
      entries.set(meta.id, execute);
      lookup.set(meta.id, meta);
      lookup.set(meta.modelToolName, meta);
    }
  }

  const sales = { kind:'read', permission:'sales:board:read', sensitivity:'aggregate' };
  register('sales', [
    ...READ_TOOLS.map(tool => ({ ...sales, ...tool, description:descriptions[tool.id],
      execute:input => executeReadTool(tool, input) })),
    ...[salesRoster, salesCustomersSearch].map(tool => ({ ...sales, ...tool, sensitivity:'scoped_summary',
      execute:input => envelope(tool, input.context, tool.execute(input)) })),
  ]);

  register('directives', [directivesStatus, directivesDraft]);

  // Local adapters own their readers. Do not hand them the Sales database,
  // runtime environment, account services or the caller's Cookie.
  function registerDepartmentTools(department, tools) {
    register(department, tools, ({ execute }, meta) => ({ context, args }) => {
      const { tenantKey, personId, asOf, businessDate, scopeLevel } = context;
      const projection = execute({ tenantKey, personId, asOf, businessDate, scopeLevel }, args);
      return envelope(meta, context, projection);
    });
  }

  const resolveTool = name => lookup.get(name);
  function listTools(actor) {
    if (!isBrainGrant(actor, deps)) throw forbidden();
    if (actor.channel === 'feishu_dm') actor.reverify({ snapshot:true });
    return [...entries.keys()].map(resolveTool).filter(tool =>
      (!readOnly(actor) || (tool.kind === 'read' && tool.id !== directivesDraft.id)) &&
      can(actor.boardActor, tool.permission) && actor.boardActor.scopeOf(tool.permission) === 'ALL' &&
      (tool.department !== 'directives' || bossDirectivesEnabled(deps.sourceEnv, actor.personId)) &&
      (tool.kind === 'read' || tool.id === directivesDraft.id) &&
      (tool.id !== 'sales.cohort.v1' || bossCohortEnabled(deps.sourceEnv, actor.personId)));
  }
  function listPublicMeta(actor) {
    const tools = listTools(actor).map(({ inputSchema, ...meta }) => meta);
    return { departments:[...new Set(tools.map(tool => tool.department))], tools };
  }
  function listModelTools(actor) {
    return listTools(actor).map(({ modelToolName:name, description, inputSchema:parameters }) =>
      ({ type:'function', function:{ name, description, parameters } }));
  }
  async function invokeTool(actor, name, rawArgs, turn) {
    const tool = resolveTool(name);
    if (readOnly(actor) && (tool?.kind !== 'read' || tool.id === directivesDraft.id)) throw forbidden();
    if (!tool || !listTools(actor).includes(tool)) throw forbidden();
    checkInput(rawArgs);
    const { id, modelToolName, department, title } = tool;
    const shared = READ_TOOLS.some(item => item.id === id);
    const args = shared ? validateArgs(id, rawArgs) : validateSchemaArgs(tool.inputSchema, rawArgs);
    const execute = entries.get(id);
    if (id === directivesDraft.id) {
      if (!turn?.lease || !turn.directiveBus || ![1,2].includes(turn.draftCalls)) throw forbidden();
      const current = await actor.reverify();
      return { toolId:id, modelToolName, department, title, metricVersion:tool.metricVersion, drilldowns:[],
        ...execute({ actor:current, args, turn }) };
    }
    const compute = id === directivesStatus.id
      ? input => envelope(tool, input.context, execute({ ...input, salesEpoch:actor.salesEpoch }))
      : execute;
    const result = await runBossAllReadSnapshot({ actor, tool:id, permission:tool.permission, args, deps }, compute);
    const { status, asOf, metricVersion, coverage, data, semantics } = result;
    const drilldowns = data?.items?.map(item => item.drilldown).filter(Boolean) ?? [];
    return { toolId:id, modelToolName, department, title, status, asOf, metricVersion,
      coverage, data, drilldowns, caveats:semantics.caveats };
  }
  return Object.freeze({ registerDepartmentTools, listTools, listPublicMeta, listModelTools, resolveTool, invokeTool });
}

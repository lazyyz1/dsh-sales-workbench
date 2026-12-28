export const READ_TOOLS_PATH = '/sales/m-api/read-tools';
export const READ_TOOL_BODY_LIMIT = 16 * 1024;

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

const choice = (values, fallback) => ({ type: 'string', enum: values, default: fallback });
const teamId = { type: 'string', pattern: '^[\\w-]{1,64}$' };
const groupBy = choice(['none', 'sales'], 'none');
const date = { type: 'string', format: 'date', pattern: '^\\d{4}-\\d{2}-\\d{2}$' };
const categories = ['materialPending', 'scheduledPlans', 'cohortReview', 'ownershipAndIntake', 'complianceAndRisk'];
function tool(id, title, metricVersion, properties, constraints = {}) {
  return { id, title, metricVersion, readOnly: true, modelCalls: 0,
    inputSchema: { type: 'object', additionalProperties: false, properties, ...constraints } };
}

export const READ_TOOLS = freeze([
  tool('sales.summary.v1', '经营汇总', 'sales-summary-v1', {
    range: choice(['today', 'week', 'month'], 'today'),
    groupBy: choice(['none', 'sales', 'wecomAccount'], 'none'), teamId,
  }),
  tool('sales.cohort.v1', '同批客资跟进', 'sales-cohort-v1', {
    date, from: date, to: date, teamId, includeTeamBreakdown: { type: 'boolean', default: false },
  }, { dependentRequired: { from: ['to'], to: ['from'] }, not: { required: ['date', 'from'] } }),
  tool('sales.focusCustomers.v1', '重点客户管道', 'sales-focus-customers-v1', { groupBy, teamId }),
  tool('sales.workItems.v1', '可核工作事项', 'sales-work-items-v1', {
    categories: { type: 'array', minItems: 1, maxItems: categories.length, uniqueItems: true,
      items: { type: 'string', enum: categories } },
    groupBy, teamId,
  }),
]);

export const READ_TOOL_IDS = Object.freeze(READ_TOOLS.map(item => item.id));
export const READ_TOOL_PATHS = Object.freeze(READ_TOOL_IDS.map(id => READ_TOOLS_PATH + '/' + id));
export const isReadToolsPath = path => path === READ_TOOLS_PATH || READ_TOOL_PATHS.includes(path);

// Method checks live inside the protected handler so even 405 gets private headers and an audit event.
export const READ_TOOL_ROUTE_SPECS = freeze([READ_TOOLS_PATH, ...READ_TOOL_PATHS].map((path, index) => ({
  path, kind: 'exact', access: 'team', transport: 'web', method: index ? 'POST' : 'GET',
  ...(index && { bodyLimit: READ_TOOL_BODY_LIMIT }),
})));

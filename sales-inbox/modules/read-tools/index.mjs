import { RequestError } from '../../core/request-error.mjs';
import { READ_TOOLS, READ_TOOL_ROUTE_SPECS } from './registry.mjs';
import { createReadToolRoutes } from './routes.mjs';
import { toolEnabled } from './policy.mjs';
import { validateArgs } from './schema.mjs';
import { runSnapshot } from './snapshot.mjs';
import { envelope } from './coverage.mjs';
import { execute as summary } from './tools/summary.mjs';
import { execute as cohort } from './tools/cohort.mjs';
import { execute as focusCustomers } from './tools/focus-customers.mjs';
import { execute as workItems } from './tools/work-items.mjs';
import { project as projectSummary } from './projections/summary.mjs';
import { project as projectCohort } from './projections/cohort.mjs';
import { project as projectFocus } from './projections/focus-customers.mjs';
import { project as projectWorkItems } from './projections/work-items.mjs';

const implementations = new Map([
  ['sales.summary.v1', [summary, projectSummary]],
  ['sales.cohort.v1', [cohort, projectCohort]],
  ['sales.focusCustomers.v1', [focusCustomers, projectFocus]],
  ['sales.workItems.v1', [workItems, projectWorkItems]],
]);

export function createSalesReadTools(deps) {
  function listSalesReadTools(request, audit) {
    return runSnapshot({ request, tool: null, args: {}, deps, audit }, ({ context }) => ({
      schemaVersion: 1, tools: READ_TOOLS.filter(({ id }) =>
        toolEnabled(deps.sourceEnv, context.personId, id, context.scopeLevel)),
    }));
  }
  function invokeSalesReadTool(request, tool, body, audit) {
    const metadata = READ_TOOLS.find(item => item.id === tool);
    if (!metadata) throw new RequestError(404);
    const args = validateArgs(tool, body);
    const [execute, project] = implementations.get(tool);
    return runSnapshot({ request, tool, args, deps, audit }, input => {
      const raw = execute(input);
      if (raw?.then) throw new RequestError(503);
      return envelope(metadata, input.context, project(raw, input.context, args));
    });
  }
  const service = { listSalesReadTools, invokeSalesReadTool };
  return { ...service, routes: createReadToolRoutes(service, deps), routeSpecs: READ_TOOL_ROUTE_SPECS };
}

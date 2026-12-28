import { RequestError } from '../../core/request-error.mjs';
import { READ_TOOLS, READ_TOOL_ROUTE_SPECS } from './registry.mjs';
import { createReadToolRoutes } from './routes.mjs';
import { toolEnabled } from './policy.mjs';
import { validateArgs } from './schema.mjs';
import { runSnapshot } from './snapshot.mjs';
import { executeReadTool } from './executor.mjs';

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
    return runSnapshot({ request, tool, args, deps, audit }, input => executeReadTool(metadata, input));
  }
  const service = { listSalesReadTools, invokeSalesReadTool };
  return { ...service, routes: createReadToolRoutes(service, deps), routeSpecs: READ_TOOL_ROUTE_SPECS };
}

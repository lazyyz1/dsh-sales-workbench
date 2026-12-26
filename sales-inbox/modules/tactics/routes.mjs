import { reply } from '../../core/http.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { parseEmployeeAllowlist, tacticLibraryEnabled } from '../merge/auto-filing-policy.mjs';
import { bodyLimit, invalid, jsonBody, mobileTenantRoute, parameters, readSnapshot, wrongMethod } from '../mobile-api/shared.mjs';
import { TACTIC_CASES_PATH } from '../shared/contracts.mjs';
import { listCases, reviewCase, saveCase } from './index.mjs';

const roles = new Set(['boss','admin','platform_admin','sales_manager']);
const base = {path:TACTIC_CASES_PATH,kind:'exact',transport:'web',access:'team',methods:['GET','POST'],bodyLimit};
export const tacticRouteSpecs = [base,...['approve','revoke'].map(action=>({
  ...base,path:base.path+'/:id/'+action,methods:['POST'],action,
  matcher:new RegExp('^'+base.path+'/([A-Za-z0-9_-]{1,128})/'+action+'$'),
}))];

function authorize({actor,person},env) {
  actor.assertCurrent();
  const raw = env.DSH_SALES_TACTIC_REVIEWERS;
  if (!person?.id || person.id!==actor.realActorId || person.status!=='active' || person.feishu_tenant!==actor.tenantId ||
      person.sales_removed || person.roster_dismissed || actor.boardSummaryOnly || !actor.roles.some(role=>roles.has(role)) ||
      (raw!==undefined && !parseEmployeeAllowlist(raw)?.has(person.id)))
    throw new RequestError(403,'需要案例审核权限',{code:'FORBIDDEN_SCOPE'});
}

export function createTacticRoutes({storage,mobileAuth,sourceEnv,now=Date.now}) {
  const off = () => reply(404,{error:'找不到该入口'});
  return tacticRouteSpecs.map(spec=>{
    const handle = mobileTenantRoute(mobileAuth,async (request,identity,url)=>{
      authorize(identity,sourceEnv);
      if (!spec.methods.includes(request.method)) throw wrongMethod();
      const tenant = identity.actor.tenantId;
      if (request.method==='GET') {
        const {offset='0'} = parameters(url.searchParams,['offset']);
        if (!/^(0|[1-9]\d{0,8})$/.test(offset) || request.body) throw invalid();
        return readSnapshot(storage,()=>{
          authorize(identity,sourceEnv);
          return reply(200,storage.read(db=>listCases(db,tenant,Number(offset))));
        });
      }
      parameters(url.searchParams,[]);
      const caseId = spec.matcher?.exec(url.pathname)?.[1];
      if (spec.action && !caseId) return off();
      const body = await jsonBody(request);
      return storage.transaction(()=>storage.read(db=>{
        if (!tacticLibraryEnabled(sourceEnv)) return off();
        authorize(identity,sourceEnv);
        const ctx = {tenant,actor:identity.actor.realActorId,now:now()};
        const result = spec.action ? reviewCase(db,ctx,caseId,spec.action,body) : saveCase(db,ctx,body);
        return reply(200,result);
      }));
    });
    return [spec.path,async request=>{
      const response = tacticLibraryEnabled(sourceEnv) ? await handle(request) : off();
      response.headers.set('Cache-Control','private, no-store');
      return response;
    }];
  });
}

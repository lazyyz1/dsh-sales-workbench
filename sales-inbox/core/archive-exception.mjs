import { readFileSync } from 'node:fs';

// Read-only decision for one already approved transfer. This does not grant
// department permissions or replace the active employee and direct ACL checks.
export function readDepartmentException(path) {
  if (!path) return null;
  try { return JSON.parse(readFileSync(path,'utf8')); }
  catch { return null; }
}

export async function checkDepartmentException(consent, context) {
  if (!consent || !context.approval || !consent.department ||
      ['customer','owner','tenant','space','node','doc','destination','approval'].some(
        key=>!context[key] || context[key]!==consent[key])) return null;
  const {former,department}=consent;
  if (former===context.owner || !context.former.includes(former) ||
      !context.isActive(former) || !context.isActive(context.owner)) return null;
  try {
    const query=new URLSearchParams({page_size:'50'});
    const seen=new Set();
    for (;;) {
      const {data}=await context.api.authorized('/wiki/v2/spaces/'+encodeURIComponent(context.space)+'/members?'+query,{method:'GET'});
      if (data?.members?.some(m=>m.member_type==='department' && m.member_id===department && m.member_perm==='edit')) break;
      if (!data?.has_more || !data.page_token || seen.has(data.page_token) || seen.size>=20) return null;
      seen.add(data.page_token);
      query.set('page_token',data.page_token);
    }
    for (const id of [former,context.owner]) {
      const open=context.openId(id);
      if (!open) return null;
      const {data}=await context.api.authorized('/contact/v3/users/'+encodeURIComponent(open)+
        '?user_id_type=open_id&department_id_type=open_department_id',{method:'GET'});
      const user=data?.user;
      if (user?.open_id!==open || user.status?.is_activated!==true || user.status.is_resigned ||
          user.status.is_frozen || !user.department_ids?.includes(department)) return null;
    }
    return former;
  } catch { return null; }
}

// The employee directory exposes a display status ('placeholder'), so check
// the original login status and all identity tables on the same DB snapshot.
export function isUnlinkedPlaceholder(storage,id) {
  if (!storage.sqlite || !id?.startsWith('P-')) return false;
  return storage.read(db=>!!db.prepare(`SELECT 1 FROM people p
    WHERE p.id=? AND p.placeholder=1 AND p.status='pending-login'
      AND coalesce(p.feishu_tenant,'')='' AND coalesce(p.feishu_open_id,'')=''
      AND coalesce(p.feishu_user_id,'')='' AND coalesce(p.feishu_union_id,'')=''
      AND NOT EXISTS(SELECT 1 FROM people_feishu WHERE person_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM people_feishu_union WHERE person_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM people_feishu_user WHERE person_id=p.id)`).get(id));
}

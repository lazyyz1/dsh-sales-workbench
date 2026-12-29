import { redactFollowupText } from '../../../sales-grading.mjs';
import { containsContact } from '../../mobile-api/shared.mjs';

export const queryRule = { type:'string', minLength:1, maxLength:60 };
export const maskedIdentity = value => typeof value === 'string' && (
  /[*＊]/.test(value) ||
  /(?:已脱敏|未核实|待核实|未命名|姓名未提供|未显示|已隐藏)/.test(value) ||
  /^(?:未知(?:客户|用户|联系人)?|暂无|匿名(?:客户|用户)?)$/.test(value.trim())
);

export function label(value) {
  if (typeof value !== 'string') return '';
  const masked = value.normalize('NFKC').replace(/[\u200b-\u200d\ufeff]/g, '').trim().replace(/\p{Nd}{11,}/gu, '***');
  const text = redactFollowupText(masked, 120);
  return containsContact(text) ? '***' : text;
}

export const salesRoster = {
  id:'sales.roster.v1', title:'在职销售名录', metricVersion:'sales-roster-v1',
  description:'仅查当前公司在职且有销售资格的员工，按姓名筛选。重名时用人员编号区分，不含工作号或联系方式。',
  inputSchema:{ type:'object', additionalProperties:false, properties:{ query:queryRule } },
  execute({ context, args }) {
    // resolveScope already selected activeSalesMembers in this transaction.
    const query = args.query?.normalize('NFKC').trim().toLowerCase() ?? '';
    const members = [];
    for (const personId of context.allowedPersonIds) {
      const name = label(context.nameOf(personId));
      if (name.toLowerCase().includes(query)) members.push({ personId, name, department:'sales', active:true });
    }
    return { status:'ok', coverage:{ roster:'ok' }, data:{ total:members.length, members } };
  },
};

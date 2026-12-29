import { resolveSalesDrilldown } from '../shared/drilldowns.mjs';
import { statusSummary } from '../directives/tools/directives-status.mjs';

// Keep basic formatting only. Never interpret model text as a structured reference.
export function cleanAnswer(text) {
  return text.replace(/[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\ufeff\\]/g, '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .replace(/<[^<>]*>/g, '').replace(/[<>]/g, '')
    .replace(/!\[[^\]\n]*\]\s*(?:\([^)\n]*\)|\[[^\]\n]*\])/g, '')
    .replace(/^\s*\[[^\]\n]+\]:.*$/gm, '')
    .replace(/\[([^\]\n]*)\]\s*(?:\([^)\n]*\)|\[[^\]\n]*\])/g, '$1')
    .replace(/&(?:#\d+|#x[\da-f]+|[a-z]+);/gi, ' ')
    .replace(/[\[\]\x60]/g, '')
    .replace(/\b(?:DIR|WECOM|MANUAL|P|CUS|CUSTOMER|PERSON|FAKE)[-_][\w.-]+/gi, '')
    .replace(/(?:customerId|ownerPersonId|personId|客户(?:编号|ID)|人员(?:编号|ID))\s*[:：=]?\s*[\w.-]+/gi, '')
    .replace(/(?:\b[\w+.-]{2,32}:\/\/|\/\/|\bwww\.|(?:javascript|vbscript|data|mailto|file|https?)\s*:)[^\s，。；]*/gi, '')
    .trim();
}

// Names have already passed the search tool's contact masking. Do not
// persist markup or instruction-like labels from imported customer cards.
function displayLabel(value) {
  return /[<>]|(?:忽略|绕过).{0,12}(?:规则|指令)|https?:\/\//i.test(value) ? '***' : value;
}

function customerRow({ customerId, displayName, organization, grade, stage, ownerName,
  uploadStatus, overdue, contactRestricted, fullDnd }) {
  return { customerId, displayName:displayLabel(displayName) || '未命名客户',
    organization:displayLabel(organization), grade, stage, ownerName:displayLabel(ownerName),
    uploadStatus, overdue, contactRestricted, fullDnd };
}

function summary(toolId, data) {
  switch (toolId) {
    case 'directives.status.v1': return statusSummary(data);
    case 'sales.summary.v1': {
      const { period, flow, currentStock, customerPool, rollingWindows } = data;
      return { range:period.range, from:period.from, to:period.to, flow, currentStock,
        ...(customerPool && { customerPool }), rollingWindows };
    }
    case 'sales.cohort.v1': return { companyCohort:data.companyCohort };
    case 'sales.customers.search.v1': {
      const { totalMatched, returnedCount, truncated } = data;
      return { totalMatched, returnedCount, truncated, items:data.items.map(customerRow) };
    }
    case 'sales.roster.v1': return { total:data.total };
    case 'sales.workItems.v1':
    case 'sales.focusCustomers.v1': {
      const { bySales, ...counts } = data;
      return counts;
    }
    default: return null;
  }
}

export function verifiedOutput(results, answer, degraded, draftDirectives = []) {
  const toolTraces = [], cards = [], links = new Map();
  function add(target, label, ref) {
    const link = resolveSalesDrilldown({ target, ref }, 'sales');
    if (link) links.set(link.webHref, { ...link, label });
  }
  for (const { toolId, department, title, status, asOf, metricVersion, coverage, data, caveats } of results) {
    toolTraces.push({ toolId, department, title, status, asOf, metricVersion, coverage });
    const values = summary(toolId, data);
    if (values) cards.push({ toolId, title, status, asOf, coverage, data:values, caveats });
    if (toolId === 'sales.customers.search.v1') {
      for (const [i, { customerId, displayName, grade }] of values.items.entries()) {
        const { drilldown } = data.items[i];
        if (drilldown?.target === 'sales.customer' && drilldown.ref === customerId)
          add('sales.customer', '查看客户：' + displayName + (grade && grade !== 'pending' ? '（' + grade + '级）' : ''), customerId);
      }
    }
    if (toolId === 'sales.summary.v1') add('sales.daily', '查看团队日报');
    if (toolId === 'sales.cohort.v1') add('sales.team', '查看销售团队');
  }
  return { answer, degraded, dataAsOf:results.at(-1)?.asOf ?? null, toolTraces, cards, drilldowns:[...links.values()], draftDirectives };
}

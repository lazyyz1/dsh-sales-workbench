import { crmBusinessDate, dateInTimezone, instantForDate, shiftBusinessDate } from '../../business-clock.mjs';
import { isSalesWorkday } from '../../followup-recommendation.mjs';

const lower = { S: 'A', A: 'B', B: 'C' };
export const reviewDueText = '待复核：已有 1 个工作日无新依据，第 2 个工作日仍无新依据将降一级';
export const isTopProspect = grade => !grade.nonTarget && ['S', 'A'].includes(grade.grade);

export function manualGradeFields(grade, at) {
  return { sabcGrade: grade, gradeSource: 'manual', gradeLastCustomerAt: null, gradeReviewAt: at, gradeSinceAt: at,
    gradeSuggestion: null, gradeReturnReason: '', gradeDowngradeReason: '' };
}

// 上线切换：v1 时代的旧等级不按旧时间补算复核，而从 v2 上线时刻起算，避免上线首扫把旧 S/A 批量降级。
// 生产在 core.env 配 DSH_SALES_SABC_V2_SINCE=<上线时刻 ISO>；未配置时不截断（测试与无旧数据部署）。
export function reviewStart(at, since = process.env.DSH_SALES_SABC_V2_SINCE) {
  if (!at) return at;
  const floor = Date.parse(since || '');
  return Number.isFinite(floor) && Date.parse(at) < floor ? new Date(floor).toISOString() : at;
}

function gradeBeforeReview(crm) {
  const grade = crm.sabcGrade || 'pending';
  if (crm.gradeSource === 'manual') return grade;
  if (crm.identity === 'teacher') return 'C';
  return crm.scale === 'small' && ['S', 'A'].includes(grade) ? 'B' : grade;
}

export function gradeReview(crm = {}, now = Date.now()) {
  const grade = gradeBeforeReview(crm);
  const view = { grade, nonTarget: Boolean(crm.nonTarget || crm.gradeSource !== 'manual' && crm.identity === 'teacher'), scale: crm.scale || 'unknown',
    reviewDue: false, autoDowngraded: Boolean(crm.autoDowngraded), returning: Boolean(!['won','lost'].includes(crm.terminalType) && (crm.gradeReturnReason || crm.gradeSuggestion?.returning)),
    decayed: crm.gradeDowngradeReason || '' };
  const anchor = reviewStart(crm.gradeReviewAt || crm.gradeLastCustomerAt);
  if (!lower[grade] || !anchor || crm.terminalType || ['won', 'sleeping', 'lost'].includes(crm.stage)) return view;
  const today = dateInTimezone(now), follow = crmBusinessDate(crm.nextFollowAt);
  if (follow && follow > today) return view;
  const start = follow ? Math.max(+new Date(anchor), instantForDate(follow)) : anchor;
  const last = dateInTimezone(start);
  if (!last || !today || last > today) return view;
  let reason;
  if (grade === 'B') {
    if (new Date(now) - new Date(start) >= 7 * 86400000) reason = '连续 7 天无新依据，B 自动降为 C';
  } else {
    let count = 0;
    for (let day = last; day < today && count < 2;) {
      day = shiftBusinessDate(day, 1);
      if (isSalesWorkday(day)) count++;
    }
    view.reviewDue = count === 1;
    if (count === 2) reason = '连续 2 个工作日无新依据，' + grade + ' 自动降为 ' + lower[grade];
  }
  return reason ? { ...view, grade: lower[grade], decayed: reason, autoDowngraded: true } : view;
}

// 在扫描或命令事务内兑现读侧已经到期的一级降级，下一次复核从落账时重新计时。
export function settleGradeReview(crm, at) {
  const review = gradeReview(crm, at);
  const fromGrade = gradeBeforeReview(crm);
  if (review.grade === fromGrade) return { crm };
  const event = { type: 'grade-downgrade', fromGrade, toGrade: review.grade,
    at, text: review.decayed, source: 'chat-sabc-v2' };
  return { crm: { ...crm, sabcGrade: review.grade, autoDowngraded: true, gradeReviewAt: at,
    gradeSinceAt: at, gradeDowngradeReason: review.decayed, gradeSuggestion: null }, event };
}

const question = /(?:多少钱|怎么收费|何时开课|什么时候开课)|(?:产品|课程|方案|价格|报价|开课|线下|试用|收费).{0,24}(?:吗|呢|么|如何|多少|怎么|什么|[?？])|(?:请问|想问|想了解|介绍一下|咨询|怎么|如何|什么时候).{0,24}(?:产品|课程|方案|价格|开课|试用|收费)/;
export function returnSignal(turns, since, freshKeys) {
  const relevant = turns.filter(row => row.from === '客户' || row.from === '销售')
    .filter(row => !since || Date.parse(row.at) >= Date.parse(since))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const fresh = row => row.from === '客户' && freshKeys.has(row.key);
  const inquiry = relevant.findLast(row => fresh(row) && question.test(row.text));
  if (inquiry) return { reason: '客户在新依据中询问产品', quote: inquiry.text.slice(0, 120) };
  let previous, runs = 0;
  for (const row of relevant) {
    if (row.from !== previous) runs++;
    previous = row.from;
  }
  const customer = relevant.findLast(fresh);
  return runs >= 8 && customer ? { reason: '客户与销售连续交互达到 4 轮', quote: customer.text.slice(0, 120) } : null;
}

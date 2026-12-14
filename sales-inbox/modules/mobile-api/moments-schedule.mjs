import { randomUUID } from 'node:crypto';
import { dateInTimezone, instantForDate, shiftBusinessDate } from '../../business-clock.mjs';
import { RequestError } from '../../core/request-error.mjs';
import { assertActorCurrent } from '../../platform/authorization.mjs';
import { timestampMs } from '../shared/contracts.mjs';
import { invalid, readSnapshot } from './shared.mjs';

export const columns = Object.freeze({
  video_forward: {
    name: '视频号转发导语', instruction: '每条草稿用一两句具体的看点引出视频，不附链接；仍需给出 2–3 条不同角度的草稿。',
    angles: ['视频里的一个画面', '片中的数据或结论', '一个反常识的观点', '适合谁看', '看完能试的一个动作', '值得回看的操作细节', '视频解答的常见疑问'],
  },
  case: {
    name: '脱敏客户案例', instruction: '机构、人名和金额一律匿名，仅用“某机构”“某老师”“XX万”等占位说法，不写真实机构名、人名或具体金额。',
    angles: ['开始前的顾虑', '初次上手的难点', '决定试一试的转折', '老师的一句反馈', '落地后的工作变化', '校区试用时的小调整', '复盘时发现的误区'],
  },
  insight: {
    name: 'AI+教育干货', instruction: '分享一个教培场景下可操作的方法。',
    angles: ['能直接用的备课提示词', '批改作业的省时流程', '家校沟通的常见误区', '招生文案修改前后对比', '排课工具的一个用法', '整理课堂反馈的方法', '核对 AI 答案的小技巧'],
  },
  daily: {
    name: '真实工作日常', instruction: '围绕提供的工作细节，用生活化语气记录，不编造经历。',
    angles: ['备课时的小发现', '和校长聊天的一句话', '学员作业里的意外', '试用新工具踩的坑', '跑校区路上的见闻', '顺手整理的咨询记录', '下班前的跟进复盘'],
  },
});
export const validColumn = value => typeof value === 'string' && Object.hasOwn(columns, value);
const minute = 60_000;
const day = 1440 * minute;
const target = { promo: 4, daily: 4, case: 2 };
const schedule = [
  { key: 'morning', at: '09:40', label: '视频号转发①', required: true },
  { key: 'noon', at: '12:10', label: '日常或案例①', required: false },
  { key: 'evening', at: '17:40', label: '干货或转发②', required: false },
  { key: 'night', at: '20:40', label: '脱敏案例②', required: true },
];
const iso = time => new Date(time).toISOString();
const ownPosts = 'FROM moments_checkins WHERE tenant_key=? AND person_id=? AND undone_at IS NULL';

function slotStatus(rows, date, zone) {
  const slots = schedule.map(slot => ({ ...slot, done: false }));
  const times = slots.map(slot => instantForDate(date, slot.at, zone));
  for (const row of rows.slice(0, slots.length)) {
    let nearest = -1;
    for (const [i, slot] of slots.entries()) {
      if (!slot.done && (nearest < 0 || Math.abs(times[i] - row.posted_at) < Math.abs(times[nearest] - row.posted_at))) nearest = i;
    }
    Object.assign(slots[nearest], { done: true, postedAt: iso(row.posted_at) });
  }
  return slots;
}

function recentRatio(rows) {
  const counts = { promo: 0, daily: 0, case: 0 };
  for (const { column_key } of rows) counts[column_key === 'case' || column_key === 'daily' ? column_key : 'promo']++;
  const short = Object.keys(target).filter(key => target[key] * rows.length / 10 - counts[key] >= 0.5);
  const labels = { promo: '推广', daily: '日常', case: '案例' };
  return { ...counts, target, hint: short.length ? '近' + rows.length + '条中可适当增加' + short.map(k => labels[k]).join('、') + '，目标配比为 4:4:2。' : '' };
}

export function createMomentsSchedule({ storage, now, timezone }) {
  function nurture(actor, at = now()) {
    const row = storage.read(db => db.prepare('SELECT since, until FROM moments_nurture WHERE tenant_key=? AND person_id=?')
      .get(actor.tenantId, actor.realActorId));
    return row ? { active: at >= row.since && at < row.until, since: iso(row.since), until: iso(row.until) }
      : { active: false, since: null, until: null };
  }

  function today(actor, at = now()) {
    return readSnapshot(storage, () => storage.read(db => {
      assertActorCurrent(actor);
      const owner = [actor.tenantId, actor.realActorId];
      const zone = timezone();
      const date = dateInTimezone(at, zone), start = instantForDate(date, '00:00', zone);
      const end = instantForDate(shiftBusinessDate(date, 1), '00:00', zone);
      const rows = db.prepare('SELECT id, column_key, posted_at ' + ownPosts + ' AND posted_at>=? AND posted_at<? ORDER BY posted_at')
        .all(...owner, start, end);
      const recent = db.prepare('SELECT column_key, posted_at ' + ownPosts + ' ORDER BY posted_at DESC LIMIT 10').all(...owner);
      const warnings = [];
      if (rows.filter(row => row.column_key !== 'daily').length > 2) {
        warnings.push({ code: 'TOO_MANY_PROMOS', message: '今日推广类发圈已超过 2 条。' });
      }
      if (recent.length && at - recent[0].posted_at < 120 * minute) {
        warnings.push({ code: 'TOO_CLOSE', message: '距上次发圈不足 2 小时，建议稍后再发。' });
      }
      return { slots: slotStatus(rows, date, zone), warnings, ratio: recentRatio(recent), nurture: nurture(actor, at),
        checkins: rows.map(row => ({ id: row.id, column: row.column_key, postedAt: iso(row.posted_at) })) };
    }));
  }

  function checkin(actor, { column, postedAt }) {
    return storage.transaction(() => storage.read(db => {
      assertActorCurrent(actor);
      const at = now(), zone = timezone();
      const posted = postedAt === undefined ? at : timestampMs(postedAt);
      if (!validColumn(column) || !Number.isFinite(posted) || posted > at || dateInTimezone(posted, zone) !== dateInTimezone(at, zone)) throw invalid();
      const owner = [actor.tenantId, actor.realActorId];
      if (db.prepare('SELECT 1 ' + ownPosts + ' AND posted_at>? AND posted_at<? LIMIT 1').get(...owner, posted - minute, posted + minute)) {
        throw new RequestError(409, '一分钟内已打过卡', { code: 'DUPLICATE_CHECKIN' });
      }
      db.prepare('INSERT INTO moments_checkins(id,tenant_key,person_id,column_key,posted_at) VALUES (?,?,?,?,?)')
        .run(randomUUID(), ...owner, column, posted);
      return today(actor, at);
    }));
  }

  function undo(actor, id) {
    return storage.transaction(() => storage.read(db => {
      assertActorCurrent(actor);
      const at = now(), zone = timezone();
      const start = instantForDate(dateInTimezone(at, zone), '00:00', zone);
      const updated = db.prepare(`UPDATE moments_checkins SET undone_at=?
        WHERE id=? AND tenant_key=? AND person_id=? AND posted_at BETWEEN ? AND ? AND undone_at IS NULL`)
        .run(at, id, actor.tenantId, actor.realActorId, start, at);
      if (!updated.changes) throw new RequestError(404, '找不到本人今天的有效打卡', { code: 'CHECKIN_NOT_FOUND' });
      return today(actor, at);
    }));
  }

  function setNurture(actor, active) {
    if (typeof active !== 'boolean') throw invalid();
    return storage.transaction(() => storage.read(db => {
      assertActorCurrent(actor);
      const at = now();
      if (active !== nurture(actor, at).active) {
        if (active) db.prepare(`INSERT INTO moments_nurture(tenant_key,person_id,since,until) VALUES(?,?,?,?)
          ON CONFLICT(tenant_key,person_id) DO UPDATE SET since=excluded.since, until=excluded.until`)
          .run(actor.tenantId, actor.realActorId, at, at + 14 * day);
        else db.prepare('UPDATE moments_nurture SET until=? WHERE tenant_key=? AND person_id=?').run(at, actor.tenantId, actor.realActorId);
      }
      return nurture(actor, at);
    }));
  }
  return { today, checkin, undo, nurture, setNurture };
}

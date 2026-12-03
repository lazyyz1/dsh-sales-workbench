#!/usr/bin/env node
// Dispatch through the running sales core. The ordinary team session supplies tenant,
// administrator identity and audit attribution. No second scheduler or SQLite writer.
import { parseArgs } from 'node:util';
import { validBusinessDate } from '../sales-inbox/business-clock.mjs';

export const help = `首次导入管理
  node scripts/first-import-orchestrator.mjs status [--origin URL]
  node scripts/first-import-orchestrator.mjs start --person ID或姓名 [--device ID] [--cutoff YYYY-MM-DD]
  node scripts/first-import-orchestrator.mjs start --all-installed [--cutoff YYYY-MM-DD]
  node scripts/first-import-orchestrator.mjs report --person ID或姓名 [--json]
  node scripts/first-import-orchestrator.mjs approve --person ID或姓名
  node scripts/first-import-orchestrator.mjs rescan --person ID或姓名

每条命令均支持 --origin，默认 http://127.0.0.1:3093。远程服务须使用 HTTPS。
通过环境变量 DSH_SALES_ADMIN_COOKIE 提供管理员工作台会话 Cookie。
start 会重新打开已结束的批次。--all-installed 对每个已配对员工执行一次。
approve 验收当前报告并开启日常更新。`;

function options(args) {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, tokens: true, options: {
      origin: { type: 'string' }, person: { type: 'string' }, device: { type: 'string' }, cutoff: { type: 'string' },
      json: { type: 'boolean' }, 'all-installed': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    } });
  } catch { throw new Error('参数无效，请使用 --help'); }
  const { values, positionals, tokens } = parsed;
  if (values.help) return { help: true };
  const keys = tokens.filter(t => t.kind === 'option').map(t => t.name);
  const [command] = positionals;
  const allowed = { status: [], start: ['person', 'device', 'cutoff', 'all-installed'], report: ['person', 'json'],
    approve: ['person'], rescan: ['person'] };
  if (!Object.hasOwn(allowed, command) || positionals.length !== 1 || new Set(keys).size !== keys.length ||
      keys.some(k => k !== 'origin' && !allowed[command].includes(k))) throw new Error('命令或参数无效，请使用 --help');
  for (const key of ['person', 'device']) {
    if (key in values && (!values[key].trim() || values[key].length > 180 || /[\x00-\x1f]/.test(values[key]))) throw new Error('人员或设备参数无效');
  }
  if (command !== 'status' && Boolean(values.person) === Boolean(values['all-installed']) ||
      values['all-installed'] && values.device) throw new Error('请指定一位员工或使用 --all-installed');
  if ('cutoff' in values && !validBusinessDate(values.cutoff)) throw new Error('截止日期格式应为 YYYY-MM-DD');
  const origin = URL.parse(values.origin ?? 'http://127.0.0.1:3093');
  if (!origin || origin.href !== origin.origin + '/' || !(origin.protocol === 'https:' ||
      origin.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) throw new Error('工作台 origin 无效');
  return { ...values, origin: origin.origin, command };
}

const cell = value => String(value ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\|/g, '／');
export function renderReport(r) {
  const p = r.pipeline, t = r.totals;
  return ['# 首次导入完成报告', '', [r.personName, r.deviceName, '历史截至 ' + r.cutoffDate, '生成于 ' + r.generatedAt].map(cell).join(' · '),
    '', '客户 ' + t.total + ' 位，有回复 ' + t.collected + '，无回复 ' + t.silent + '，无会话 ' + t.absent +
      '，待认领 ' + t.claim + '，已转接 ' + t.transferred + '，无权读取 ' + t.denied + '。',
    Object.entries(r.grades).map(([g, n]) => g + ' ' + n).join(' · '),
    '已评级 ' + p.graded + ' · 已画像 ' + p.portraitDone + ' · 总表已写 ' + p.tableWritten +
      ' · 一户一档已同步 ' + p.followupSynced + '、跳过 ' + p.followupSkipped,
    '', '## S/A 重点客户', '', ...r.keyCustomers.map(k => '- ' + [k.grade, k.name, k.id, k.source, k.reason, k.lastCustomerAt].filter(Boolean).map(cell).join(' · ')),
    '', '## 异常明细（' + p.exceptionsCount + '）', '', ...r.exceptions.map(e => '- ' + [e.name, e.id, e.classification, e.reason].map(cell).join(' · '))].join('\n');
}

export async function run(args, { env = process.env, fetchImpl = fetch, print = console.log } = {}) {
  const opt = options(args);
  if (opt.help) { print(help); return; }
  const cookie = env.DSH_SALES_ADMIN_COOKIE;
  if (!cookie || /[\r\n]/.test(cookie)) throw new Error('请通过 DSH_SALES_ADMIN_COOKIE 提供管理员会话');
  async function request(body) {
    let response;
    try {
      response = await fetchImpl(opt.origin + '/sales/team-api/first-backfill-team', {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30000),
        headers: { cookie, origin: opt.origin, ...(body && { 'content-type': 'application/json' }) },
        ...(body && { body: JSON.stringify(body) }),
      });
    } catch { throw new Error('无法连接工作台或请求超时'); }
    if (!response.ok) throw new Error('工作台请求失败（HTTP ' + response.status + '）');
    try { return await response.json(); } catch { throw new Error('工作台未返回有效 JSON'); }
  }
  const { installedDevices, batches, waiting } = await request();
  const people = [...batches, ...waiting];
  if (opt.command === 'status') {
    print(['| 员工 | 员工 ID | 电脑 | 设备 ID | 在线 | 企微 / 采集 | 批次 | 已评级 |',
      '|---|---|---|---|---|---|---|---|', ...installedDevices.map(d => {
        const b = people.find(p => p.person === d.person);
        return '| ' + [b?.name, d.person, d.name, d.id, d.online ? '是' : '否', d.wecomState + ' / ' + d.state,
          b?.state || '未发起', (b?.graded || 0) + '/' + (b?.total || 0)].map(cell).join(' | ') + ' |';
      })].join('\n'));
    return;
  }
  const exact = people.find(p => p.person === opt.person);
  const selected = opt['all-installed'] ? people.filter(p => installedDevices.some(d => d.person === p.person)) :
    exact ? [exact] : people.filter(p => p.name === opt.person);
  if (!selected.length) throw new Error('找不到符合条件的员工');
  if (!opt['all-installed'] && selected.length > 1) throw new Error('存在同名员工，请使用员工 ID');
  let failed = 0;
  for (const p of selected) {
    if (opt.command === 'report') {
      if (!p.report) throw new Error('该员工尚无首次导入完成报告');
      print(opt.json ? JSON.stringify(p.report, null, 2) : renderReport(p.report));
      return;
    }
    if (opt.command === 'start' && !installedDevices.some(d => d.person === p.person && (!opt.device || opt.device === d.id))) {
      throw new Error('该员工没有匹配的已配对电脑');
    }
    if (opt.command !== 'start' && !p.id) throw new Error('该员工尚无首次导入批次');
    try {
      const result = await request({ action: opt.command, person: p.person, id: p.id, generation: p.generation,
        device: opt.device, cutoffDate: opt.cutoff });
      print(cell(p.name) + ' · ' + cell(result.state));
    } catch (error) {
      if (!opt['all-installed']) throw error;
      failed++;
      print(cell(p.name) + ' · ' + error.message);
    }
  }
  if (failed) throw new Error(failed + ' 位员工未能发起首次导入');
}

if (import.meta.main) {
  run(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
}

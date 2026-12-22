import { customerGradeText } from './chat-grading.mjs';
import { redactFollowupText } from './sales-grading.mjs';
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { contextHash } from './customer-ai-context.mjs';
import { renderJourneyFlowSvg, renderSummaryCardSvg } from './followup-graphics-svg.mjs';

const exec = promisify(execFile);
const scriptPath = fileURLToPath(new URL('./followup-graphics-win.ps1', import.meta.url));
const short = (value, max = 52) => {
  const text = redactFollowupText(value, Infinity).replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max - 1) + '…' : text;
};
const list = (items, fallback, max = 4, maxLen = 46) => {
  const clean = (items || []).map(item => short(item, maxLen)).filter(Boolean).slice(0, max);
  return clean.length ? clean : [fallback];
};
const timeLabel = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const fmtAt = value => Number.isFinite(Date.parse(value)) ? timeLabel.format(new Date(value)) : '';

function badgeStyle(grade, stage, stopped) {
  if (stopped) return { badgeBg: '#FEF2F2', badgeBorder: '#FECACA', badgeColor: '#B91C1C' };
  if (stage === '已成交') return { badgeBg: '#F0FDF4', badgeBorder: '#BBF7D0', badgeColor: '#15803D' };
  if (grade === 'S') return { badgeBg: '#FFFBEB', badgeBorder: '#FDE68A', badgeColor: '#B45309' };
  if (grade === 'A') return { badgeBg: '#FFF1F2', badgeBorder: '#FECDD3', badgeColor: '#BE123C' };
  if (grade === 'B') return { badgeBg: '#EFF6FF', badgeBorder: '#BFDBFE', badgeColor: '#1D4ED8' };
  return { badgeBg: '#F1F5F9', badgeBorder: '#CBD5E1', badgeColor: '#475569' };
}

export function buildFollowupGraphicSpecs(snapshot) {
  const { picture, recommendation: advice, minutes } = snapshot;
  const active = picture.purchases.find(item => item.id === picture.activePurchaseId) || picture.purchases[0];
  const grade = picture.customerGrade ? customerGradeText(picture.customerGrade) : active?.gradeCleared ? '已清空' : active?.grade ? active.grade + ' 级' :
    picture.legacy?.grade ? picture.legacy.grade + ' 级(历史)' : '待评级';
  const stage = active?.restriction === 'won' ? '已成交' :
    active?.restriction === 'closed' ? '已结束' : picture.stage || '跟进中';
  const fields = picture.fields || {};
  const card = minutes?.summaryCard;

  const overviewLines = card?.overviewLines?.length ? card.overviewLines.slice(0, 3).map(v => short(v, 88)) : [
    [snapshot.owner?.name && '负责人：' + snapshot.owner.name,
      fields.company?.value && '机构：' + short(fields.company.value, 28),
      '覆盖 ' + (snapshot.coverage?.done ?? 0) + '/' + (snapshot.coverage?.total ?? 0) + ' 组沟通'].filter(Boolean).join(' ｜ '),
    '当前结论：' + short(minutes?.tldr || snapshot.progress?.text || advice?.why || '已建立客户档案，等待后续推进', 82),
  ];

  const needItems = card?.needs?.length ? card.needs : [
    active?.fields?.needs?.value || fields.needs?.value,
    fields.business?.value,
    ...(snapshot.notes || []).slice(0, 2).flatMap(note => (note.customer || []).slice(0, 1).map(q => q.text)),
  ];
  const purchaseItems = card?.purchases?.length ? card.purchases : [
    ...(picture.purchases || []).slice(0, 3).map(item =>
      item.name + ' · ' + (item.grade ? item.grade + '级' : '待评') +
      (item.fields?.budget?.value ? ' · 预算 ' + short(item.fields.budget.value, 18) : '')),
    fields.budget?.value && !picture.purchases?.length ? '预算：' + fields.budget.value : '',
  ];
  const progressItems = card?.progress?.length ? card.progress : [
    '当前阶段：' + stage,
    snapshot.lastReply ? '客户最近回复：' + fmtAt(snapshot.lastReply) : '客户尚未回复',
    snapshot.lastSales ? '销售最近跟进：' + fmtAt(snapshot.lastSales) : '暂无销售外发记录',
    advice?.days != null ? '距上次未回跟进：已过 ' + advice.days + ' 天（联系 ' + advice.attempts + ' 天）' : '',
  ];
  const blockerItems = card?.blockers?.length ? card.blockers : [
    ...(active?.blockers || []),
    advice?.blocker,
    fields.concerns?.value,
    fields.decision?.value ? '决策链：' + fields.decision.value : '',
    picture.contact?.stopped ? '联系限制：客户要求停止主动联系' : picture.contact?.description ? '联系偏好：' + picture.contact.description : '',
  ];
  const strategyItems = picture.contact?.canFollow === false ? ['勿扰，仅保留已确认约定与内部安排'] : card?.strategy?.length ? card.strategy : [
    advice ? advice.label + '：' + advice.action : '',
    ...(picture.actions || []).filter(item => item.state === 'pending').slice(0, 2).map(item =>
      (item.type === 'appointment' ? '已确认预约：' : '跟进计划：') + item.text + (item.at ? ' (' + String(item.at).slice(0, 10) + ')' : '')),
    ...(snapshot.notes || []).slice(0, 1).map(note => note.suggestion ? 'AI建议(未执行)：' + note.suggestion : ''),
  ];

  const summaryCard = {
    headline: short(card?.headline || ('客户全景档案：' + snapshot.name), 38),
    badge: short(grade + ' · ' + stage, 18),
    ...badgeStyle(picture.customerGrade || active?.grade, stage, picture.contact?.stopped),
    overviewLines,
    topSectionLabel: '客户画像与当前推进态势',
    topCards: [
      { title: '核心需求与痛点', items: list(needItems, '待进一步沟通确认需求') },
      { title: '购买事项与预算评级', items: list(purchaseItems, '暂未锁定具体购买事项') },
      { title: '推进节奏与互动状态', items: list(progressItems, '处于初次建联阶段') },
    ],
    bottomSectionLabel: '卡点洞察与下一步策略',
    bottomCards: [
      { title: '顾虑异议与决策卡点', items: list(blockerItems, '暂无明确卡点，需持续核实决策条件') },
      { title: '下一步策略与行动节点', items: list(strategyItems, '围绕客户核心诉求安排下一步跟进') },
    ],
  };

  const rawSteps = card?.journeySteps?.length
    ? card.journeySteps.slice(-7).map(item => ({
      label: short(item.label || item.stage || '跟进节点', 18),
      at: short(item.at || '', 14),
      detail: short(item.detail || '', 44),
      tone: item.tone || 'blue',
    }))
    : (snapshot.publicationNotes || snapshot.notes || []).slice(-6).map(note => {
      const first = note.customer?.[0] || note.results?.[0] || note.sales?.[0];
      const tone = note.correction ? 'purple' : note.channel === '电话' ? 'orange' :
        note.customer?.length ? 'teal' : 'blue';
      return {
        label: short(note.title || (note.channel + (note.customer?.length ? ' · 客户互动' : ' · 销售跟进')), 18),
        at: fmtAt(note.at),
        detail: short(note.summary || note.correction?.text || first?.text || '记录一次跟进沟通', 44),
        tone,
      };
    });

  if (picture.contact?.canFollow !== false && advice && rawSteps.length < 7) {
    rawSteps.push({
      label: short('下一步：' + advice.label, 18),
      at: advice.time?.date || '待安排',
      detail: short(advice.action || advice.why, 44),
      tone: advice.state === 'pass' ? 'rose' : advice.state === 'delivery' ? 'green' : 'orange',
    });
  }

  const journeyFlow = rawSteps.length ? { title: '跟进脉络与阶段节点', steps: rawSteps } : null;
  return {
    summaryCard,
    summaryHash: contextHash(summaryCard),
    journeyFlow,
    journeyHash: journeyFlow ? contextHash(journeyFlow) : null,
  };
}

async function rasterizeSvg(svgDoc, outFile, dir, execute) {
  if (!svgDoc) return null;
  const svgPath = join(dir, outFile.replace(/\.png$/i, '.svg'));
  const pngPath = join(dir, outFile);
  writeFileSync(svgPath, svgDoc.svg, 'utf8');
  const attempts = [
    ['rsvg-convert', ['-f', 'png', '-w', String(svgDoc.width), '-h', String(svgDoc.height), '-o', pngPath, svgPath]],
    ['resvg', [svgPath, pngPath]],
  ];
  let lastError;
  for (const [cmd, args] of attempts) {
    try {
      await execute(cmd, args, { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024 });
      if (existsSync(pngPath)) {
        return { buffer: readFileSync(pngPath), width: svgDoc.width, height: svgDoc.height, fileName: outFile };
      }
    } catch (error) {
      lastError = error;
      if (error?.code !== 'ENOENT') throw error;
    }
  }
  const missing = new Error('SVG rasterizer unavailable');
  missing.code = lastError?.code === 'ENOENT' ? 'ENOENT' : 'RENDER_FAILED';
  throw missing;
}

export async function renderFollowupGraphics(snapshot, { execute = exec, platform = process.platform,
  slots = ['summary', 'journey'] } = {}) {
  const specs = buildFollowupGraphicSpecs(snapshot);
  if (!slots.includes('summary')) specs.summaryCard = null;
  if (!slots.includes('journey')) specs.journeyFlow = null;
  const dir = mkdtempSync(join(tmpdir(), 'dsh-followup-gfx-'));
  try {
    if (platform !== 'win32') {
      const summaryDoc = specs.summaryCard ? renderSummaryCardSvg(specs.summaryCard) : null;
      const journeyDoc = specs.journeyFlow ? renderJourneyFlowSvg(specs.journeyFlow) : null;
      const summaryPng = await rasterizeSvg(summaryDoc, 'summary-card.png', dir, execute);
      const journeyPng = await rasterizeSvg(journeyDoc, 'journey-flow.png', dir, execute);
      return { specs, summaryPng, journeyPng, degraded: false };
    }
    if (!existsSync(scriptPath)) {
      return { specs, summaryPng: null, journeyPng: null, degraded: true, reason: 'renderer-unavailable' };
    }
    const inputPath = join(dir, 'spec.json');
    writeFileSync(inputPath, JSON.stringify({ summaryCard: specs.summaryCard, journeyFlow: specs.journeyFlow }), 'utf8');
    const shell = existsSync('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
      ? 'powershell.exe' : 'pwsh.exe';
    const { stdout } = await execute(shell, [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-File', scriptPath, '-InputPath', inputPath, '-OutDir', dir,
    ], { windowsHide: true, timeout: 20000, maxBuffer: 2 * 1024 * 1024 });
    const meta = JSON.parse((stdout || '{}').trim() || '{}');
    const readImg = (file, info) => {
      const full = join(dir, file);
      if (!info || !existsSync(full)) return null;
      return { buffer: readFileSync(full), width: info.width, height: info.height, fileName: file };
    };
    return {
      specs,
      summaryPng: readImg('summary-card.png', meta.summaryCard),
      journeyPng: readImg('journey-flow.png', meta.journeyFlow),
      degraded: false,
    };
  } catch (error) {
    return { specs, summaryPng: null, journeyPng: null, degraded: true,
      reason: error?.code === 'ENOENT' ? 'renderer-unavailable' : 'render-failed' };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

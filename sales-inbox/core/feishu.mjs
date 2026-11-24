import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createFeishuTransport } from '../feishu-api.mjs';
import { replyKnowledgeSources } from '../feishu-reply-knowledge.mjs';
import { RequestError } from './request-error.mjs';

const execFileAsync = promisify(execFile);

export function createFeishuServices({ env = process.env, fetchImpl = fetch, now = Date.now } = {}) {
  const feishuConfig = {
    base: env.DSH_SALES_FEISHU_BASE_TOKEN || '',
    table: env.DSH_SALES_FEISHU_LEADS_TABLE || '',
    url: env.DSH_SALES_FEISHU_BASE_URL || 'https://open.feishu.cn/base/',
  };

  const wecomReportTable = env.DSH_SALES_FEISHU_WECOM_REPORT_TABLE || '';
  const feishuReportTables = {
    daily: { id: env.DSH_SALES_FEISHU_DAILY_TABLE || '' },
    focus: { id: env.DSH_SALES_FEISHU_FOCUS_TABLE || '' },
  };
  for (const table of Object.values(feishuReportTables)) {
    const url = new URL(feishuConfig.url);
    url.search = new URLSearchParams({ table: table.id });
    table.url = url.href;
  }

  const feishuCliScript = () => env.DSH_SALES_LARK_CLI_JS ||
    join(env.APPDATA || '.', 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');

  async function callFeishuCommand(args, errorMessage) {
    const cli = feishuCliScript();
    if (!existsSync(cli)) throw Object.assign(new RequestError(503, '本机未找到飞书命令行工具。'), { definitelyNotSent: true });
    try {
      const { stdout } = await execFileAsync(process.execPath, [
        cli, ...args,
      ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
      const { ok, data } = JSON.parse(stdout);
      if (!ok || !data) throw new Error('Invalid Feishu response');
      return data;
    } catch (error) {
      throw Object.assign(new RequestError(502, errorMessage), { definitelyNotSent: ['ENOENT', 'EACCES'].includes(error.code) });
    }
  }

  const feishuTransport = createFeishuTransport({ cli: callFeishuCommand, env, fetchImpl, now });
  const callFeishuCli = (args, errorMessage) => feishuTransport.call(args, errorMessage);

  async function callFeishu(action, args, table = feishuConfig.table) {
    if (!feishuConfig.base || !table) throw new RequestError(503, '请先配置飞书 Base 和对应数据表。');
    return callFeishuCli(['base', action, '--base-token', feishuConfig.base, '--table-id', table, '--as', 'user', ...args],
      '飞书操作未确认，请检查本机飞书登录和表格权限，再重试。');
  }

  async function loadSalesKnowledge() {
    const space = env.DSH_SALES_FEISHU_WIKI_SPACE || '';
    const sampleToken = replyKnowledgeSources[0].token;
    if (!space || !sampleToken) throw new RequestError(503, '请先配置飞书知识库。');
    const wikiLink = token => new URL('/wiki/' + token, feishuConfig.url).href;
    const [directory, excerpt] = await Promise.allSettled([
      callFeishuCli(['wiki', '+node-list', '--space-id', space, '--page-size', '50', '--as', 'user', '--format', 'json'],
        '无法读取飞书销售知识库目录，请检查本机飞书授权。'),
      callFeishuCli(['docs', '+fetch', '--doc', wikiLink(sampleToken), '--scope', 'keyword', '--keyword', '先说客户为什么需要',
        '--context-after', '1', '--doc-format', 'markdown', '--as', 'user'],
      '无法读到产品介绍正文，请在飞书里打开原文。'),
    ]);
    if (directory.status === 'rejected') throw directory.reason;
    if (!Array.isArray(directory.value.nodes)) throw new RequestError(502, '飞书返回了无法读取的知识目录。');
    const nodes = directory.value.nodes.filter(node => /^[A-Za-z0-9_]+$/.test(node.node_token || '') && node.title)
      .map(node => ({ title: node.title, url: wikiLink(node.node_token), hasChildren: node.has_child === true }));
    const home = nodes.find(node => node.title.startsWith('首页'))?.url;
    const doc = excerpt.status === 'fulfilled' ? excerpt.value.document : null;
    const content = typeof doc?.content === 'string' ? doc.content.replace(/^<fragment[^>]*>\s*|\s*<\/fragment>$/g, '').trim() : '';
    const sample = content ? { title: '产品卖点与产品介绍', url: wikiLink(sampleToken), content: content.slice(0, 700) } : null;
    return { title: '鑫世界私域销售部', home, nodes, hasMore: directory.value.has_more === true, sample };
  }

  return { feishuConfig, wecomReportTable, feishuReportTables, feishuTransport, callFeishuCli, callFeishu, loadSalesKnowledge };
}

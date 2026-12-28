import { bindRestrictionPolicy, readerPolicy, createKnowledgeCache, sameRestrictionPolicy } from '../modules/sidebar/restricted-knowledge-sources.mjs';
import { callViewApi } from '../daily-views.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { createFeishuTransport } from '../feishu-api.mjs';
import { replyKnowledgeFor } from '../feishu-reply-knowledge.mjs';
import { RequestError } from './request-error.mjs';
import { isRetired, retiredMessage } from '../retired-tables.mjs';

const execFileAsync = promisify(execFile);

export function resolveDailyTarget({ base, url = 'https://open.feishu.cn/base/', dailyBase, dailyUrl, dailyTable }) {
  const targetBase = dailyBase || base;
  const targetUrl = new URL(dailyUrl || url, url);
  if (!dailyUrl && targetBase && (dailyBase && dailyBase !== base || targetUrl.pathname === '/base/')) {
    targetUrl.pathname = '/base/' + encodeURIComponent(targetBase);
  }
  targetUrl.searchParams.set('table', dailyTable || '');
  return { base: targetBase, table: dailyTable, url: targetUrl.href };
}

export function createFeishuServices({ env = process.env, fetchImpl = fetch, now = Date.now, sandbox, readProfile,
  targets, storage, allowCli = true, execute = execFileAsync } = {}) {
  const feishuConfig = {
    get base() { return env.DSH_SALES_FEISHU_BASE_TOKEN || ''; },
    get table() { return env.DSH_SALES_FEISHU_LEADS_TABLE || ''; },
    get url() { return env.DSH_SALES_FEISHU_BASE_URL || 'https://open.feishu.cn/base/'; },
  };

  const wecomReportTable = () => env.DSH_SALES_FEISHU_WECOM_REPORT_TABLE || '';
  const report = variable => ({
    get id() { return env[variable] || ''; },
    get url() {
      const url = new URL(feishuConfig.url);
      url.search = new URLSearchParams({ table: this.id });
      return url.href;
    },
  });
  const feishuReportTables = { daily: report('DSH_SALES_FEISHU_DAILY_TABLE'), focus: report('DSH_SALES_FEISHU_FOCUS_TABLE') };

  const feishuCliScript = () => env.DSH_SALES_LARK_CLI_JS ||
    join(env.APPDATA || '.', 'npm', 'node_modules', '@larksuite', 'cli', 'scripts', 'run.js');

  async function callFeishuCommand(args, errorMessage) {
    sandbox?.cli(args);
    const cli = feishuCliScript();
    if (!allowCli || !existsSync(cli)) throw Object.assign(new RequestError(503, '本机未找到飞书命令行工具。'), { definitelyNotSent: true });
    try {
      const { stdout } = await execute(process.execPath, [
        cli, ...args,
      ], { windowsHide: true, timeout: 15000, maxBuffer: 1024 * 1024, encoding: 'utf8' });
      const { ok, code, data } = JSON.parse(stdout);
      if (!(ok || args[0] === 'api' && code === 0) || data == null) throw new Error('Invalid Feishu response');
      return data;
    } catch (error) {
      throw Object.assign(new RequestError(502, errorMessage), { definitelyNotSent: ['ENOENT', 'EACCES'].includes(error.code) });
    }
  }

  const feishuTransport = createFeishuTransport({ cli: callFeishuCommand, env, fetchImpl, now, sandbox });
  const policyNow = () => readerPolicy(feishuTransport.application, storage, targets?.knowledge?.());
  const cachedKnowledge = createKnowledgeCache(now, policyNow, 128);
  const callFeishuCli = (args, errorMessage) => {
    if (args[1] === '+record-upsert') sandbox?.cli(args);
    return feishuTransport.call(args, errorMessage);
  };

  bindRestrictionPolicy(callFeishuCli, policyNow);

  async function sendFeishuGroupText({ chatId, text, card, idempotencyKey }, application = feishuTransport.application) {
    const errorMessage = '飞书群消息发送结果未确认';
    const app = application();
    if (app) {
      const uuid = typeof idempotencyKey === 'string' && idempotencyKey && (/^[A-Za-z0-9_-]{1,50}$/.test(idempotencyKey) ? idempotencyKey :
        createHash('sha256').update(idempotencyKey).digest('hex').slice(0, 48));
      const response = await app.authorized('/im/v1/messages?receive_id_type=chat_id', {
        method: 'POST', payload: { receive_id: chatId, msg_type: card ? 'interactive' : 'text', content: JSON.stringify(card || { text }), ...(uuid && { uuid }) },
      });
      const message = response?.data;
      if (typeof message?.message_id !== 'string' || !/^om_[A-Za-z0-9_-]+$/.test(message.message_id) ||
          (Object.hasOwn(message, 'chat_id') && message.chat_id !== chatId)) throw new RequestError(502, errorMessage);
      return message.message_id;
    }
    const result = await callFeishuCommand(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot',
      ...(card ? ['--msg-type', 'interactive', '--content', JSON.stringify(card)] : ['--text', text]), '--idempotency-key', idempotencyKey, '--format', 'json'], errorMessage);
    const message = result.message ?? result.item ?? result;
    if (!/^om_[A-Za-z0-9_-]+$/.test(message.message_id || '') || message.chat_id && message.chat_id !== chatId) {
      throw new RequestError(502, errorMessage);
    }
    return message.message_id;
  }

  async function callFeishu(action, args, table = feishuConfig.table, base) {
    const explicit = targets && !targets.legacyEnabled();
    const allowed = explicit ? ['leads', 'wecom', 'master', 'daily', 'focus'].map(name => targets.table(name))
      .filter(row => row?.table === table && (!base || row.base === base)) : [];
    const bases = new Set(allowed.map(row => row.base));
    const destination = explicit ? bases.size === 1 && allowed[0].base : base || feishuConfig.base;
    if (targets ? targets.retired(destination, table).status === 'retired' : isRetired(table)) {
      throw new RequestError(410, retiredMessage);
    }
    if (!destination || !table) throw new RequestError(503, '请先配置飞书 Base 和对应数据表。', { code: 'unconfigured' });
    if (action.startsWith('+view-')) {
      const app = feishuTransport.application();
      return callViewApi(action, args, destination, table, async (path, options = {}) => {
        if (app) return (await app.authorized(path, options)).data;
        if (options.method) sandbox?.check('feishu', false, '维护日报视图', { path });
        const [endpoint, query] = path.split('?');
        return callFeishuCommand(['api', options.method || 'GET', '/open-apis' + endpoint, '--as', 'user',
          ...(query ? ['--params', JSON.stringify(Object.fromEntries(new URLSearchParams(query)))] : []),
          ...(options.payload ? ['--data', JSON.stringify(options.payload)] : [])], '飞书视图操作未确认');
      });
    }
    return callFeishuCli(['base', action, '--base-token', destination, '--table-id', table, '--as', 'user', ...args],
      '飞书操作未确认，请检查本机飞书登录和表格权限，再重试。');
  }

  async function knowledgeRead(scope, revision, args, errorMessage, valid, policy, resource) {
    sandbox?.cli(args);
    const credentials = createHash('sha256').update(JSON.stringify([env.DSH_SALES_FEISHU_MODE,
      env.DSH_SALES_FEISHU_APP_ID, env.DSH_SALES_FEISHU_APP_SECRET])).digest('hex');
    return cachedKnowledge({policy,resource,directory:args[0]==='wiki',ttl:60000,valid,
      identity:scope?.tenantId && [scope,revision,credentials,feishuCliScript(),args],
      fetch:()=>callFeishuCli(args,errorMessage)});
  }

  // A root change and discovery of its backing document can advance two successive generations.
  async function loadSalesKnowledge(scope, retries=2) {
    const policy=policyNow();
    if (!policy.ok) throw new RequestError(503, '无法核实知识隔离范围。');
    const profile = readProfile?.();
    const space = env.DSH_SALES_FEISHU_WIKI_SPACE || '';
    const legacy = !targets || targets.legacyEnabled();
    const sampleToken = profile && legacy ? profile.products.find(product => product.knowledgeNode)?.knowledgeNode : replyKnowledgeFor(env)[0].token;
    if (!space || !sampleToken && !targets?.knowledge?.()?.playbookConflict) throw new RequestError(503, '请先配置飞书知识库。');
    const wikiBase = (legacy ? profile?.knowledge.wikiUrl : env.DSH_SALES_FEISHU_WIKI_URL) || feishuConfig.url;
    const wikiLink = token => new URL('/wiki/' + token, wikiBase).href;
    const [directory, excerpt] = await Promise.allSettled([
      knowledgeRead(scope, profile?.revision, ['wiki', '+node-list', '--space-id', space, '--page-size', '50', '--as', 'user', '--format', 'json'],
        '无法读取飞书销售知识库目录，请检查本机飞书授权。', value => Array.isArray(value?.nodes), policy),
      !sampleToken ? null : knowledgeRead(scope, profile?.revision, ['docs', '+fetch', '--doc', wikiLink(sampleToken), '--scope', 'keyword', '--keyword', '先说客户为什么需要',
        '--context-after', '1', '--doc-format', 'markdown', '--as', 'user'],
      '无法读到产品介绍正文，请在飞书里打开原文。', value => typeof value?.document?.content === 'string', policy, sampleToken),
    ]);
    if (!sameRestrictionPolicy(policy,policyNow())) {
      if (retries>0) return loadSalesKnowledge(scope,retries-1);
      throw new RequestError(503, '知识隔离范围已变化。');
    }
    if (directory.status === 'rejected') throw directory.reason;
    if (!Array.isArray(directory.value.nodes)) throw new RequestError(502, '飞书返回了无法读取的知识目录。');
    const nodes = directory.value.nodes.filter(node => /^[A-Za-z0-9_]+$/.test(node.node_token || '') && node.title)
      .map(node => ({ title: node.title, url: wikiLink(node.node_token), hasChildren: node.has_child === true }));
    const home = nodes.find(node => node.title.startsWith('首页'))?.url;
    const doc = excerpt.status === 'fulfilled' ? excerpt.value?.document : null;
    const content = typeof doc?.content === 'string' ? doc.content.replace(/^<fragment[^>]*>\s*|\s*<\/fragment>$/g, '').trim() : '';
    const sample = content ? { title: '产品卖点与产品介绍', url: wikiLink(sampleToken), content: content.slice(0, 700) } : null;
    return { title: profile ? profile.companyName + profile.departmentName : '鑫世界私域销售部', home, nodes,
      hasMore: directory.value.has_more === true, sample };
  }

  return { feishuConfig, wecomReportTable, feishuReportTables, feishuTransport, callFeishuCli, callFeishu,
    loadSalesKnowledge, sendFeishuGroupText };
}

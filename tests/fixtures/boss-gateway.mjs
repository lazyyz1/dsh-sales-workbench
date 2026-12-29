import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { startWorkbenchServer } from '../../sales-inbox/server.mjs';
import { createSalesAccounts } from '../../sales-inbox/sales-accounts.mjs';
import { initializeWorkbench } from '../../sales-inbox/store/index.mjs';
import { createOfficeGateway } from '../../deploy/linux/office-gateway.mjs';

const origin = 'https://office.invalid';

function login(accounts, name, tenantKey = 'tenant') {
  return accounts.loginCompanyFeishu({ appId:'app', tenantKey, name, userId:name, openId:'ou_' + name },
    { tenantKey }).headers.get('set-cookie').split(';')[0];
}

const proxyToken = 'P'.repeat(40);
const dedicated = 'D'.repeat(40);
const serviceHeaders = { 'x-office-boss-brain-auth':'Bearer ' + dedicated };

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server.address().port;
}

async function setup(t, { team = false, overrides = {}, fetchImpl, sandbox, voiceInput, screenshotVlm, now = () => Date.parse('2026-12-28T04:00:00Z') } = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), 'boss-brain-'));
  const storage = initializeWorkbench(dataDir);
  const office = {employeeRoles:{}};
  const accounts = createSalesAccounts({storage, office, now});
  const { id } = accounts.directory.login({userId:'boss', name:'boss', openId:'ou_boss', appId:'app', tenantKey:'tenant'});
  office.employeeRoles[id] = { boss:'boss', sales:'admin' };
  const cookie = login(accounts, 'boss');
  const env = {DSH_BOSS_BRAIN:'1', DSH_BOSS_BRAIN_EMPLOYEES:id, DSH_BOSS_BRAIN_PROXY_TOKEN:dedicated,
    DSH_SALES_CONFIG_KEY:'54'.repeat(32), DSH_OFFICE_PUBLIC_ORIGIN:origin, ...overrides};
  let service, gateway;
  if (team) {
    const probe = createServer();
    gateway = { origin, port:await listen(probe) };
    await new Promise(resolve => probe.close(resolve));
  }
  const servers = [];
  t.after(async () => {
    for (const server of servers) await new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
    await service?.stop();
    storage.close();
    rmSync(dataDir, { recursive:true, force:true });
  });
  service = await startWorkbenchServer({ dataDir, clock:{now, setInterval:() => 0, clearInterval() {}},
    fetch:fetchImpl ?? (() => { throw Error('offline'); }),
    config:{env, office, proxyToken, gateway, sandbox, voiceInput, ...(screenshotVlm && {screenshotVlm,mobileAi:{enabled:true}}), port:0, cloud:true, syncDaemon:false,
      company:{tenantKey:'tenant'}, createFeishuLogin:() => ({ teamAppId:() => 'app' })} });
  const direct = (path, options = {}) => send(service.origin, path, cookie,
    { ...options, headers:{ ...serviceHeaders, ...options.headers } });
  return {dataDir, env, office, id, cookie, service, direct, servers, accounts, storage, now, teamUrl:gateway && 'http://127.0.0.1:' + gateway.port};
}

function send(base, path, cookie, {method='GET', headers={}, body, chunked=false} = {}) {
  return new Promise((resolve, reject) => {
    const req = request(base + path, {method, headers:{...(cookie && {cookie}), ...headers,
      ...(body !== undefined && (chunked ? {'transfer-encoding':'chunked'} : {'content-length':Buffer.byteLength(body)}))}},
    res => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { text += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({status:res.statusCode, headers:res.headers, text}));
    });
    req.on('error', reject);
    req.end(body);
  });
}

async function check(promise, status, code) {
  const res = await promise;
  assert.equal(res.status, status, res.text);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers['x-content-type-options'], 'nosniff');
  const data = JSON.parse(res.text);
  if (code) assert.equal(data.code, code);
  return data;
}

const json = { 'content-type':'application/json' };
async function openOffice(f, env = f.env) {
  const forwarded = [];
  let harnessCalls = 0;
  const server = createOfficeGateway({
    coreUrl:f.service.origin, coreProxyToken:proxyToken, publicHost:new URL(origin).host, env,
    pool:{stats:() => ({}), ensure() { harnessCalls++; throw Error('unexpected Harness'); }},
    fetchImpl(url, init) {
      forwarded.push({path:new URL(url).pathname, headers:new Headers(init.headers), signal:init.signal});
      return fetch(url, init);
    },
  });
  f.servers.push(server);
  return { url:'http://127.0.0.1:' + await listen(server), forwarded, harnessCalls:() => harnessCalls };
}

export { setup, openOffice, login, send, check, json, proxyToken, dedicated, serviceHeaders, origin };

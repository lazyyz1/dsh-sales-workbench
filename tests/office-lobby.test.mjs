import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';
import { renderLoginPage } from '../deploy/linux/office-gateway.mjs';

const origin = 'https://office.example';
const employee = { id: 'P-test', name: '测试员工' };
const sales = { id: 'sales', name: '销售', status: 'ready', entry: '/?sales-entry=workbench' };
const boss = { id: 'boss', name: '老板看板', status: 'ready', entry: '/boss-board' };
const pulse = { id: 'work-pulse', name: '工作脉搏', status: 'soon' };

function element(tag) {
  return {
    tag, attributes: {}, children: [], events: {}, textContent: '',
    append(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, listener) { this.events[name] = listener; },
  };
}

function allText(node) {
  return typeof node === 'string' ? node : node.textContent + node.children.map(allText).join('');
}

function elements(node) {
  return typeof node === 'string' ? [] : [node, ...node.children.flatMap(elements)];
}

async function openPage(path, reply, storage = new Map(), userAgent = '', BroadcastChannel) {
  const url = new URL(path, origin);
  const html = renderLoginPage(url.searchParams.get('next') || '/');
  const attributes = /data-next="([^"]*)" data-next-plugin="([^"]*)"/.exec(html);
  const view = element('view');
  const title = element('title');
  const location = new URL(url);
  const navigations = [];
  const replacements = [];
  const timers = [];
  location.replace = target => navigations.push(new URL(target, origin).href);
  location.assign = location.replace;
  runInNewContext(/<script>([\s\S]+)<\/script>/.exec(html)[1], {
    location, URL, URLSearchParams, AbortController, BroadcastChannel,
    navigator: { userAgent },
    localStorage: {
      getItem: key => storage.get('local:' + key) ?? null,
      setItem: (key,value) => storage.set('local:' + key,value),
    },
    history: { replaceState(_state, _title, path) { replacements.push(path); } },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
    document: {
      body: { dataset: { next: attributes[1], nextPlugin: attributes[2] } },
      getElementById: id => id === 'view' ? view : title,
      createElement: element, createElementNS: (_, tag) => element(tag),
    },
    fetch: (endpoint, init) => endpoint === '/office-api/plugins' ? Response.json({ plugins: [sales, boss, pulse] })
      : reply(endpoint, init.body && JSON.parse(init.body)),
    setTimeout: callback => timers.push(callback), clearTimeout() {},
  });
  await setImmediate();
  function button(name) { return elements(view).find(node => node.tag === 'button' && allText(node) === name); }
  return {
    navigations, replacements, button, text:()=>allText(view),
    async click(name) {
      const node = button(name);
      assert.ok(node, name);
      await node.events.click({ currentTarget: node });
      await setImmediate();
    },
    async poll() { await timers.shift()(); await setImmediate(); },
  };
}

test('只有登录页确认公司会话已失效时才通知同源窗口复核，不广播身份或凭据', async () => {
  const messages = [];
  let closed = 0;
  class Channel {
    constructor(name) { this.name = name; }
    postMessage(data) { messages.push([this.name, data]); }
    close() { closed++; }
  }
  for (const status of [503, 200, 401]) {
    await openPage('/office-login', () => Response.json({ employee, plugins: [sales] }, { status }), new Map(), '', Channel);
    assert.equal(messages.length, status === 401 ? 1 : 0);
  }
  assert.equal(messages[0][0], 'dsh-office-session-v1');
  assert.deepEqual(Object.keys(messages[0][1]).sort(), ['at', 'type']);
  assert.equal(messages[0][1].type, 'OFFICE_LOGOUT');
  assert.ok(Number.isFinite(messages[0][1].at));
  assert.equal(closed, 1);
});

test('安卓微信同页飞书授权，原窗口被销毁后也能回到原岗位和客户书签', async () => {
  const ua = 'Mozilla/5.0 (Linux; Android 13; wv) Mobile MicroMessenger/8.0.56';
  const auth = 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?state=example';
  const storage = new Map();
  const page = await openPage('/office-login?next=' + encodeURIComponent('/sales/team?customer=c') + '#sales-reports', (path, body) => {
    if (path === '/office-api/me') return Response.json({}, { status: 401 });
    assert.equal(path, '/office-api/login/start');
    assert.deepEqual(body, { plugin: 'sales', mobile: true });
    return Response.json({ mode: 'redirect', url: auth });
  }, storage, ua);
  await page.click('用飞书登录');
  assert.deepEqual(page.navigations, [auth]);
  const ticket = 'a'.repeat(32);
  const returned = await openPage('/office-login?step=feishu#' + ticket, (path, body) => {
    assert.equal(path, '/office-api/login/poll');
    assert.deepEqual(body, { flow: ticket });
    return Response.json({ state: 'ok', employee, plugin: 'sales', next: { entry: sales.entry } });
  }, storage, ua);
  assert.deepEqual(returned.replacements, ['/office-login']);
  assert.deepEqual(returned.navigations, [origin + '/?sales-entry=workbench&customer=c#sales-reports']);
  assert.equal(storage.size, 0);
});

test('手机授权被取消或流程已失效时给出重试入口，不自动反复发起授权', async () => {
  for (const state of ['denied', 'expired']) {
    const page = await openPage('/office-login?step=feishu#' + 'b'.repeat(32), endpoint => {
      assert.equal(endpoint, '/office-api/login/poll');
      return Response.json({ state, error: '请重新登录' });
    });
    assert.deepEqual(page.navigations, []);
    assert.ok(page.button('返回登录'));
  }
});

test('手机保留扫码入口，主动选扫码时不触发同页授权', async () => {
  const page = await openPage('/office-login', (path, data) => {
    if (path === '/office-api/me') return Response.json({}, { status: 401 });
    if (path === '/office-api/login/start') {
      assert.deepEqual(data, { plugin: 'sales' });
      return Response.json({ flow: 'test', interval: 5 });
    }
    assert.equal(path, '/office-api/login/poll');
    return Response.json({ state: 'ok', employee, next: { entry: sales.entry } });
  }, new Map(), 'iPhone Mobile Safari');
  await page.click('飞书扫码登录');
  await page.poll();
  assert.deepEqual(page.navigations, [origin + sales.entry]);
});

test('匿名深链接扫码后进入销售工作台，并保留浏览器继承的书签片段', async () => {
  const landing = '/office-login?next=' + encodeURIComponent('/sales/team?firstResponse=confirm&customer=c') + '#sales-reports';
  const page = await openPage(landing, (endpoint, data) => {
    if (endpoint === '/office-api/me') return Response.json({}, { status: 401 });
    if (endpoint === '/office-api/login/start') {
      assert.deepEqual(data, { plugin: 'sales' });
      return Response.json({ flow: 'test', interval: 1 });
    }
    assert.equal(endpoint, '/office-api/login/poll');
    assert.deepEqual(data, { flow: 'test' });
    return Response.json({ state: 'ok', employee, next: { entry: sales.entry } });
  });
  assert.ok(Object.hasOwn(page.button('工作脉搏即将上线').attributes, 'disabled'));
  await page.click('飞书扫码登录');
  await page.poll();
  assert.equal(page.navigations[0], origin + '/?sales-entry=workbench&customer=c#sales-reports');
});

test('登录后不提供未获授权的老板入口，原书签不能代替岗位授权', async () => {
  const page = await openPage('/office-login?next=%2Fboss-board', (endpoint, data) => {
    if (endpoint === '/office-api/me') return Response.json({employee,plugins:[sales]});
    assert.equal(endpoint,'/office-api/enter');
    assert.equal(data.plugin,'sales');
    return Response.json({ next:{entry:sales.entry} });
  });
  assert.equal(page.button('老板看板'),undefined);
  await page.click('进入工作台');
  assert.deepEqual(page.navigations,[origin+sales.entry]);
});

test('一人一号首次提示可以跳过，同一浏览器再次登录直达原销售书签', async()=>{
  const storage=new Map();
  const start=()=>openPage('/office-login?next='+encodeURIComponent(sales.entry+'#sales-mine'), path=>{
    assert.ok(['/office-api/me','/office-api/enter'].includes(path));
    return Response.json({ employee,plugins:[sales],receptionState:'missing', next:{entry:sales.entry} });
  },storage);
  const first=await start();
  assert.equal(first.button('我的企微账号'),undefined);
  await first.click('进入工作台');
  assert.ok(first.button('核验接待号'));
  assert.equal(first.button('再绑定一个企微号'),undefined);
  await first.click('稍后，进入工作台');
  assert.deepEqual(first.navigations,[origin+sales.entry+'#sales-mine']);
  const again=await start();
  await again.click('进入工作台');
  assert.deepEqual(again.navigations,first.navigations);
});

test('身份服务故障不按未登录降级，保留只读状态重试',async()=>{
  let hit=0;
  const page=await openPage('/office-login',endpoint=>{
    assert.equal(endpoint,'/office-api/me');
    return ++hit===1 ? Response.json({error:'模拟服务异常'},{status:503}) : Response.json({},{status:401});
  });
  assert.equal(page.button('飞书扫码登录'),undefined);
  await page.click('重试');
  assert.ok(page.button('飞书扫码登录'));
  assert.equal(hit,2);
});

test('已登录员工改选老板时，销售深链接不会覆盖岗位入口', async () => {
  const page = await openPage('/office-login?next=%2Fsales%2Fteam', (endpoint, data) => {
    if (endpoint === '/office-api/me') return Response.json({ employee, plugins: [sales, boss] });
    assert.equal(endpoint, '/office-api/enter');
    assert.deepEqual(data, { plugin: 'boss' });
    return Response.json({ next: { entry: boss.entry } });
  });
  await page.click('老板看板');
  await page.click('进入工作台');
  assert.deepEqual(page.navigations, [origin + '/boss-board']);
});

test('企微回跳还原同一员工的配对深链接，绑定通过后消费 bind', async () => {
  const storage = new Map();
  const target = '/sales/team?collectorPair=p&bind=1#sales-settings';
  const start = await openPage('/office-login?step=wecom&next=' + encodeURIComponent(target), endpoint => {
    if (endpoint === '/office-api/me') return Response.json({ employee, plugins: [sales], pendingSteps: ['wecom'] });
    assert.equal(endpoint, '/office-api/wecom/start');
    return Response.json({ url: 'https://wecom.example/test' });
  }, storage);
  assert.ok(start.button('进入销售工作台'));
  await start.click('企业微信扫码绑定');
  assert.deepEqual(start.navigations, ['https://wecom.example/test']);
  const returned = await openPage('/office-login?step=wecom&result=ok', endpoint => {
    assert.equal(endpoint, '/office-api/me');
    return Response.json({ employee, plugins: [sales], pendingSteps: [] });
  }, storage);
  await returned.click('进入销售工作台');
  assert.deepEqual(returned.navigations, [origin + '/?sales-entry=workbench#sales-settings']);
  assert.equal(storage.size, 0);
});

test('预授权领号只提交订单引用，展示本人回执，回跳参数不能自报成功数',async()=>{
  const order={id:'assigned',version:2,status:'authorized',userId:'work',name:'一号',eligible:3,expiresAt:Date.now()+60000};
  const profile={employee,plugins:[sales],wecomClaims:[order]};
  const page=await openPage('/office-login?step=wecom',(endpoint,body)=>{
    if(endpoint==='/office-api/me') return Response.json(profile);
    assert.equal(endpoint,'/office-api/wecom/start');
    assert.deepEqual(body,{claim:{id:order.id,version:2}});
    return Response.json({url:'https://wecom.example/assigned'});
  });
  await page.click('扫码领号并承接');
  assert.deepEqual(page.navigations,['https://wecom.example/assigned']);
  for(const [status,pattern] of [['completed',/已承接 3 位/],['retryable',/有效期内重试/],['stale',/重新授权/]]){
    order.status=status;
    order.transferred=3;
    const result=await openPage('/office-login?step=wecom&result=ok&claim=assigned&transferred=999',()=>Response.json(profile));
    assert.match(result.text(),pattern);
    assert.doesNotMatch(result.text(),/999/);
  }
});

test('在职换人只提交指定引用，回跳按本人订单展示成功、范围变化或被抢占',async()=>{
  const order={id:'seat',version:2,status:'authorized',userId:'DuanJu_1',name:'工作号',transferable:2,expiresAt:Date.now()+60000};
  const profile={employee,plugins:[sales],wecomReassignments:[order]};
  const page=await openPage('/office-login?step=wecom',(endpoint,body)=>{
    if(endpoint==='/office-api/me') return Response.json(profile);
    assert.equal(endpoint,'/office-api/wecom/start');
    assert.deepEqual(body,{reassign:{id:'seat',version:2}});
    return Response.json({url:'https://wecom.example/seat'});
  });
  assert.match(page.text(),/DuanJu_1/);
  await page.click('扫码接手工作号');
  assert.deepEqual(page.navigations,['https://wecom.example/seat']);
  for(const [status,pattern] of [['completed',/已转交 2 位/],['stale',/未换人/],['superseded',/已失效/],['missing',/待核实/]]){
    order.status=status;
    order.transferred=2;
    if(status==='missing') profile.wecomReassignments=[];
    const result=await openPage('/office-login?step=wecom&result=ok&reassign=seat&transferred=999',()=>Response.json(profile));
    assert.match(result.text(),pattern);
    assert.doesNotMatch(result.text(),/999|绑定成功/);
  }
});

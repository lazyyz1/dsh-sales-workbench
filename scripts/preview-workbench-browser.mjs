import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

async function browserPath() {
  const candidates = [process.env.PREVIEW_WORKBENCH_BROWSER,
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    '/usr/bin/chromium', '/usr/bin/google-chrome'].filter(Boolean);
  for (const path of candidates) {
    try { await access(path); return path; } catch { /* try the next installed browser */ }
  }
  throw new Error('没有找到 Edge 或 Chromium。可用 PREVIEW_WORKBENCH_BROWSER 指定浏览器路径。');
}

async function retry(read, label) {
  const deadline = Date.now() + 12000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(75);
  }
  throw new Error('等待超时：' + label);
}

async function openBrowser(profile) {
  const browser = spawn(await browserPath(), [
    '--headless=new', '--no-first-run', '--disable-gpu', '--disable-background-networking', '--disable-component-update',
    '--disable-extensions', '--disable-sync', '--no-default-browser-check', '--remote-debugging-address=127.0.0.1',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { stdio: 'ignore', windowsHide: true });
  let failure;
  browser.on('error', error => { failure = error; });
  const closed = new Promise(resolve => browser.once('close', resolve));
  try {
    const [port, address] = await retry(async () => {
      if (failure) throw failure;
      if (browser.exitCode !== null) throw new Error('截图浏览器已退出');
      try { return (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).trim().split(/\r?\n/); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }, '打开本机浏览器');
    if (port === '3083') throw new Error('浏览器调试端口和线上实例冲突');
    const socket = new WebSocket('ws://127.0.0.1:' + port + address);
    await new Promise((resolve, reject) => {
      socket.addEventListener('open', resolve, { once: true });
      socket.addEventListener('error', reject, { once: true });
    });
    const pending = new Map();
    let sequence = 0;
    socket.addEventListener('message', event => {
      const message = JSON.parse(event.data);
      const task = pending.get(message.id);
      if (!task) return;
      pending.delete(message.id);
      clearTimeout(task.timer);
      if (message.error) task.reject(new Error(task.method + '：' + message.error.message));
      else task.resolve(message.result);
    });
    socket.addEventListener('close', () => {
      for (const task of pending.values()) { clearTimeout(task.timer); task.reject(new Error('浏览器连接已关闭')); }
      pending.clear();
    });
    const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(method + ' 超时')); }, 12000);
      pending.set(id, { method, resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' });
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    const send = (method, params) => call(method, params, sessionId);
    await send('Page.enable');
    await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: profile });
    return {
      send,
      async close() {
        try { await call('Browser.close'); } catch { /* browser can close before sending a response */ }
        socket.close();
        await Promise.race([closed, delay(2500)]);
        if (browser.exitCode === null) browser.kill();
        await closed;
      },
    };
  } catch (error) { browser.kill(); await closed; throw error; }
}

export async function captureWorkbench({ origin, outputDir, views, designs, designOnly, screenshots, verify, verifyM2 }) {
  const profile = await mkdtemp(join(tmpdir(), 'sales-workbench-preview-'));
  let browser;
  try {
    browser = await openBrowser(profile);
    const { send } = browser;
    async function evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
      return result.result.value;
    }
    const app = source => evaluate(`((doc, win) => { ${source} })(document.querySelector('iframe')?.contentDocument,
      document.querySelector('iframe')?.contentWindow)`);
    async function navigate(name, reference = false) {
      const [width, height] = name === 'Mobile' ? [390, 844] : name === 'Sidebar' ? [280, 900]
        : name === 'FeishuCards' ? [960, 640] : [1440, 900];
      await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });
      const url = origin + (reference ? '/reference/' : '/preview/') + name;
      const response = await send('Page.navigate', { url });
      if (response.errorText) throw new Error(response.errorText);
      await retry(async () => {
        const state = await evaluate(`(() => {
          if (location.href !== ${JSON.stringify(url)}) return {};
          const frame = document.querySelector('iframe')?.contentDocument?.body;
          return { outer: document.body?.dataset.previewReady, inner: frame?.dataset.previewReady, error: frame?.dataset.previewError };
        })()`).catch(error => {
          if (/context|navigation/i.test(error.message)) return {};
          throw error;
        });
        if (state.error) throw new Error(name + '：' + state.error);
        return state.outer === name && (reference || designOnly.has(name) || state.inner === name);
      }, name);
      await evaluate('Promise.all([document.fonts.ready, document.querySelector("iframe")?.contentDocument?.fonts.ready]).then(() => true)');
    }
    if (screenshots) {
      for (const [names, prefix, reference] of [[designs, 'reference-', true], [views.filter(name => !designOnly.has(name)), '', false]]) {
        for (const name of names) {
          await navigate(name, reference);
          const { data } = await send('Page.captureScreenshot', { format: 'png' });
          const file = prefix + name + '.png';
          await writeFile(join(outputDir, file), Buffer.from(data, 'base64'));
          console.log('已截图 ' + file);
        }
      }
    }
    const waitFor = selector => retry(() => app('return Boolean(doc?.querySelector(' + JSON.stringify(selector) + '));'), selector);
    const bodyText = () => app('return doc.body.innerText;');
    async function click(label, scope = 'body') {
      assert.equal(await app(`const node = [...doc.querySelectorAll(${JSON.stringify(scope + ' button')})]
        .find(node => node.textContent.trim() === ${JSON.stringify(label)} && node.checkVisibility());
        if (node && !node.disabled) { node.click(); return true; } return false;`), true, '点击 ' + label);
    }
    async function clickSelector(selector) {
      assert.equal(await app(`const node = doc.querySelector(${JSON.stringify(selector)});
        if (node && !node.disabled) { node.click(); return true; } return false;`), true, '点击 ' + selector);
    }
    if (verifyM2) {
      await navigate('Setup');
      await click('提醒', '.sales-split-nav');
      await waitFor('#setup-start');
      await app(`const toggle = doc.querySelector('#setup-enabled'); toggle.click();
        const originalFetch = win.fetch.bind(win);
        win.m2Saves = [];
        win.fetch = (url, options) => {
          if (String(url).includes('/setup') && options?.body) win.m2Saves.push(JSON.parse(options.body));
          return originalFetch(url, options);
        };`);
      await click('选择播报群');
      await waitFor('select[aria-label="播报群"]');
      await app(`const select = doc.querySelector('select[aria-label="播报群"]');
        select.value = 'oc_example'; select.dispatchEvent(new win.Event('change', { bubbles: true }));`);
      await click('使用这个群');
      await retry(() => app("return doc.querySelector('#setup-chatId').value === 'oc_example'"), '选群结果可见');
      assert.equal(await app("return doc.querySelector('#setup-enabled').checked"), true);
      await click('创建销售首响播报群');
      await retry(() => app("return doc.querySelector('#setup-chatId').value === 'oc_created'"), '建群结果可见');
      assert.equal(await app("return doc.querySelector('#setup-enabled').checked"), true);
      await click('保存并检测');
      await retry(async () => (await bodyText()).includes('已保存，检测通过'), '保存并检测');
      assert.deepEqual(await app("return win.m2Saves.filter(body => body.action === 'save')"),
        [{ action: 'save', step: 'notify', values: { enabled: true }, version: 3 }]);
      assert.equal(await app("return doc.querySelector('#setup-chatId').value"), 'oc_created');
      console.log('M2 浏览器通过：选群、建群与未保存字段共存，仅提交脏字段和最新配置版本');

      await navigate('Workspace');
      await app(`const originalFetch = win.fetch.bind(win);
        win.m2Version = 0;
        win.fetch = async (url, options) => {
          const response = await originalFetch(url, options);
          if (!String(url).includes('/chat?') || !win.m2Version) return response;
          const data = await response.json();
          const sample = data.active.messages.at(-1);
          data.active.messages.push({ ...sample, id: 'm2-arrived', text: 'M2 后台新增消息' });
          data.active.count++;
          return win.Response.json(data);
        };
        const container = doc.createElement('section');
        container.className = 'm2-second-workspace';
        doc.querySelector('.sales-convo-main').append(container);
        globalThis.fetch = (...args) => win.fetch(...args);
        import(new URL('/sales/team-static/workspace.js', win.location.href).href).then(module => {
          win.m2Release = module.mountChatWorkspace(container, { embedded: true, leadId: 'teacher', actor: 'manager',
            initialTab: 'reply', chatEndpoint: '/sales/team-api/chat' });
        });`);
      await waitFor('.m2-second-workspace .draft-area');
      assert.equal(await app(`const root = doc.querySelector('.m2-second-workspace');
        win.m2Timeline = root.querySelector('.timeline');
        win.m2Timeline.style.height = '100px';
        win.m2Timeline.scrollTop = 35;
        win.m2Scroll = win.m2Timeline.scrollTop;
        win.m2Dialog = root.querySelector('dialog');
        win.m2Dialog.show();
        win.m2Version++;
        return win.m2Release.refresh().then(() => Boolean(root.querySelector('[data-message="m2-arrived"]')));`), true);
      assert.deepEqual(await app(`const root = doc.querySelector('.m2-second-workspace');
        const ids = [...doc.querySelectorAll('[id]')].map(node => node.id);
        const tab = root.querySelector('[aria-selected="true"]');
        return { duplicateIds: ids.length - new Set(ids).size, sameTimeline: win.m2Timeline === root.querySelector('.timeline'),
          sameScroll: win.m2Timeline.scrollTop === win.m2Scroll && win.m2Scroll > 0, dialogOpen: win.m2Dialog.open,
          ariaLink: Boolean(doc.getElementById(tab.getAttribute('aria-controls'))) };`),
      { duplicateIds: 0, sameTimeline: true, sameScroll: true, dialogOpen: true, ariaLink: true });
      await app('win.m2Release();');
      console.log('M2 浏览器通过：后台消息增量更新，保留滚动和弹窗，两实例无重复 ID');
    }
    if (!verify) return;

    await navigate('FirstResponse');
    await click('我已回复');
    await click('确认已回复');
    await retry(async () => (await bodyText()).includes('已记录首响。'), '确认首响');
    assert.equal(await app(`return [...doc.querySelectorAll('.sales-list-line')].some(row => row.textContent.includes('王女士'));`), true);
    await navigate('Claims');
    await click('并入这位', '.sales-claim');
    await retry(async () => (await bodyText()).includes('已认领，客户档案将自动更新。'), '认领候选');
    assert.equal(await app('return doc.querySelectorAll(".sales-claim").length;'), 2);
    console.log('浏览器通过：首响确认和认领候选');

    await navigate('Workspace');
    assert.deepEqual(await app('return [...doc.querySelectorAll("[role=tab]")].map(node => node.textContent);'), ['画像', '回复', '资料']);
    await clickSelector('.inline-evidence');
    assert.equal(await app('return doc.activeElement.dataset.message === doc.querySelector(".inline-evidence").dataset.evidence;'), true);
    await click('资料', '.assistant-tabs');
    assert.match(await bodyText(), /核心需求/);
    await click('查看全部资料');
    await waitFor('dialog[open].sales-modal-box');
    await click('改');
    await waitFor('.sales-detail-main details[open] input[name="nextStep"]');
    await click('跟进记录', '.sales-detail-split nav');
    await click('撤销补录');
    await click('取消', '.sales-event-revoke');
    await clickSelector('.sales-detail-main .sales-icon-button');
    await clickSelector('[data-message="message-9"]');
    await waitFor('.draft-area');
    assert.match(await bodyText(), /价格大概什么范围/);
    await app('const draft = doc.querySelector(".draft-area textarea"); draft.value = "保留的草稿"; draft.dispatchEvent(new win.Event("input", {bubbles:true}));');
    await click('画像', '.assistant-tabs');
    await click('回复', '.assistant-tabs');
    assert.equal(await app('return doc.querySelector(".draft-area textarea").value;'), '保留的草稿');
    console.log('浏览器通过：会话权限、原话跳转、资料和草稿恢复');

    await navigate('WorkspaceReview');
    assert.deepEqual(await app('return [...doc.querySelectorAll("[role=tab]")].map(node => node.textContent);'), ['画像', '回复', '资料', '复盘']);
    await click('存为案例草稿');
    await waitFor('.sales-chat dialog[open] [data-form="case-draft"]');
    await click('生成案例草稿', '.sales-chat dialog');
    await retry(() => app('return doc.querySelector(".sales-chat dialog input[name=title]").value;'), '读取预填案例');
    await click('保存案例草稿', '.sales-chat dialog');
    await waitFor('[data-case="case-preview"]');
    await clickSelector('[data-case="case-preview"] summary');
    await click('审核并发布', '[data-case="case-preview"]');
    await retry(() => app('return doc.querySelector(\'[data-case="case-preview"] .chip\').textContent === "已发布";'), '案例发布');
    await clickSelector('[data-case="case-preview"] summary');
    await click('撤回', '[data-case="case-preview"]');
    await retry(() => app('return doc.querySelector(\'[data-case="case-preview"] .chip\').textContent === "已撤回";'), '案例撤回');
    console.log('浏览器通过：复盘及案例草稿、发布与撤回');

    await navigate('Daily');
    assert.match(await bodyText(), /待你确认/);
    await click('确认有效', '[aria-label="赵总 · 有效沟通"]');
    await retry(() => app('return ![...doc.querySelectorAll(".sales-review-list [aria-label=\'赵总 · 有效沟通\']")].some(node => node.checkVisibility());'), '移出已确认卡片');
    await waitFor('[aria-label="刘女士 · 预约"]');
    await click('改时间 / 不算');
    await waitFor('input[name="scheduledAt"]');
    assert.equal(await app('return doc.querySelector("input[name=scheduledAt]").value;'), '2026-11-25T14:00');
    await click('取消登记');
    await click('确认 14:00');
    await retry(async () => (await bodyText()).includes('暂无待确认事项'), '全部核对完毕');
    await click('确认并上传飞书');
    await retry(async () => (await bodyText()).includes('已上传到飞书'), '本地上传回执');
    console.log('浏览器通过：日报核对、改判表单和本地上传回执');

    await navigate('Team');
    for (const label of ['查看处理办法', '查看客户', '去认领', '查看采集状态', '查看日报']) assert.match(await bodyText(), new RegExp(label));
    await click('飞书客户主表');
    await waitFor('[aria-label="飞书客户主表"]');
    await click('返回团队日报');
    await waitFor('.sales-team-table');
    await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: false });
    await retry(() => app('const table = doc.querySelector(".sales-team-table"); return table.scrollWidth > table.clientWidth;'), '窄屏横滚表格');
    console.log('浏览器通过：团队五类事项和主表入口');

    await navigate('Setup');
    assert.equal(await app('return doc.querySelectorAll(".sales-split-nav").length;'), 1);
    await click('员工开通', '.sales-split-nav');
    await click('预览员工首次登录');
    await waitFor('.sales-onboarding');
    assert.equal(await app('return doc.querySelector(".sales-onboarding [aria-disabled]").tagName;'), 'SPAN');
    await click('返回设置');
    await waitFor('.sales-settings-split');
    console.log('浏览器通过：单层设置和只读员工预览');

    await navigate('Onboarding');
    assert.equal(await app('return Boolean(doc.querySelector(".sales-page"));'), false);
    await clickSelector('.sales-onboarding a[download]');
    await click('刷新开通状态');
    await waitFor('.sales-page');
    console.log('浏览器通过：员工开通完成后自动进入工作台');

    await navigate('AdminFirst');
    assert.match(await bodyText(), /先完成这几步，员工才能自己开通/);
    for (const label of ['提醒', '员工开通']) {
      await click(label, '.sales-split-nav');
      await click('重新检测');
      if (label === '提醒') await retry(async () => (await bodyText()).includes('已完成 4 / 6 步'), '提醒检测完成');
    }
    await waitFor('.sales-page');
    console.log('浏览器通过：管理员先进向导并在完成后进入工作台');

    await navigate('Dark');
    assert.equal(await app('return win.getComputedStyle(doc.querySelector(".assistant-pane")).backgroundColor;'), 'rgb(36, 38, 43)');
    await navigate('Mobile');
    assert.equal(await app('return doc.querySelector(".compact-nav").checkVisibility();'), true);
    assert.equal(await app('return doc.querySelector(".assistant-pane").checkVisibility();'), false);
    await click('分析', '.compact-nav');
    assert.equal(await app('return doc.querySelector(".assistant-pane").checkVisibility();'), true);
    assert.equal(await app('return doc.querySelector(".conversation-pane").checkVisibility();'), false);
    console.log('浏览器通过：深色原生变量及 390 像素会话单栏切换');
  } finally {
    await browser?.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 });
  }
}

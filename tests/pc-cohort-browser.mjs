// Opt-in local browser acceptance. Same Chrome, Playwright and runtime as phase3b-browser.mjs.
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { createSalesFixture } from './fixtures/phase2c-sales.mjs';
import { feed } from './fixtures/cohort-feed.mjs';
import { weComCustomerId } from '../sales-inbox/customer-keys.mjs';
import { output, harness, localTLS, launchBrowser } from './fixtures/office-browser.mjs';

const path = '/sales/m-api/customers/cohort-review/mine';
const startAt = Date.parse('2026-12-24T13:59:00Z');
async function exercise(standalone, enabled) {
  const name = !enabled ? 'off' : standalone ? 'standalone' : 'legacy';
  let modern = true;
  const keys = ['mine2','third','fourth','fifth','sixth'];
  const f = await createSalesFixture(null, {standaloneSales:standalone, standaloneBossBoard:true, startAt,
    v10Rollout:()=>({tenantId:'synthetic-sales',sales:modern?[f.people.seller]:[]}),
    salesBoss:true, cohortEnabled:true, reviewEnabled:enabled, intakeMaster:feed(keys), multiAccount:standalone,
    createPool:standalone ? undefined : args=>harness(args,()=>{}),
  });
  let browser, proxy, page;
  try {
    const {storage,ids}=f;
    for (const [index,key] of keys.entries()) {
      if (!index) continue;
      const lead=storage.getCustomer(ids.mine).body;
      const id=ids[key]=weComCustomerId('wwSynthetic',key);
      storage.insertCustomer({...lead,id,name:['','李老师','苏校长','杨老师','韩校长'][index],
        enteredAt:'2026-12-23T06:00:00Z',wecom:{...lead.wecom,externalId:key}});
    }
    storage.updateCustomer(ids.mine2,lead=>({...lead,events:[{type:'attempt',id:'miss',text:'未接通',source:'note',
      at:'2026-12-24T01:00:00Z',recordedAt:'2026-12-24T01:00:00Z'}]}));
    await f.poll();
    proxy=await localTLS(f.root);
    browser=await launchBrowser(proxy);
    const context=await browser.newContext({ignoreHTTPSErrors:true,viewport:{width:1440,height:920},
      locale:'zh-CN',timezoneId:'Asia/Shanghai'});
    const cookie=await f.login();
    await context.addCookies([{name:'sales_workbench',value:cookie.split('=')[1],url:f.origin,secure:true,httpOnly:true}]);
    page=await context.newPage();
    page.setDefaultTimeout(11000);
    const errors=[], reads=[], writes=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>{
      const url=new URL(r.url());
      if(url.pathname===path) reads.push([r.method(),url.search,r.postData()]);
      if(url.pathname.endsWith('/quick-note')) writes.push(url.pathname);
    });
    await page.goto(f.origin+'/?sales-entry=workbench&customer='+ids.mine,{waitUntil:'domcontentloaded',timeout:65000});
    const frame=page.frameLocator('iframe[src*="/sales/team"]').first();
    const card=frame.locator('.cohort-review');
    const input=frame.locator('textarea:visible').first();
    const click=txt=>card.getByText(txt,{exact:true}).click();
    const count=async (n,company=n)=>{
      await card.getByText(n+' 位',{exact:true}).waitFor();
      const r=await f.send('/api/boss-board/v1/summary?range=today',f.cookies.admin);
      assert.equal(r.status,200);
      const sales=(await r.json()).departments.find(d=>d.department==='sales');
      assert.equal(sales.cohort?.actionable,company,JSON.stringify(sales.cohort));
    };
    await input.waitFor();
    await frame.getByText('我的安排',{exact:false}).first().waitFor();
    const layout = async (target, expected) => {
      await target.locator('textarea:visible').first().waitFor();
      assert.equal(await target.locator('html').getAttribute('data-office-ui'), expected?'v10':null);
      assert.equal(await target.locator('.dossier-island').count(),expected?1:0);
      if (enabled) {
        await target.locator('.cohort-review').waitFor();
        assert.equal(await target.locator('.cohort-review-sky').count(),expected?1:0);
      }
    };
    await layout(frame,true);
    await input.fill('原客户未保存的草稿');
    // Change only the visual roster, leaving the host, ticket and card untouched.
    modern=false;
    const other=await context.newPage();
    other.setDefaultTimeout(12000);
    await other.goto(page.url(),{waitUntil:'domcontentloaded',timeout:65000});
    await layout(other.frameLocator('iframe[src*="/sales/team"]').first(),false);
    await other.screenshot({path:join(output,name+'-classic.png')});
    await other.close();
    modern=true;
    await layout(frame,true);
    assert.equal(await input.inputValue(),'原客户未保存的草稿');
    assert.equal(writes.length,0);
    if(!enabled) {
      await frame.locator('.person').filter({hasText:'周老师'}).click();
      await frame.locator('.chatTop h1').filter({hasText:'周老师'}).waitFor();
      await page.waitForTimeout(500);
      assert.equal(await card.count(),0);
      assert.equal(reads.length,0);
    } else {
      await count(5);
      assert.equal(await card.locator('.review-person').count(),3);
      await page.screenshot({path:join(output,name+'-start.png')});
      if (standalone) {
        const toggle = page.locator('#nav-toggle');
        const sidebar = page.locator('#sidebar');
        const original = await page.locator('iframe[src*="/sales/team"]').first().elementHandle();
        const settled = () => sidebar.evaluate(async node => {
          const container = node.closest('#workspace');
          await new Promise(resolve => requestAnimationFrame(resolve));
          await Promise.all(container.getAnimations().map(a=>a.finished));
        });
        const expanded = (await sidebar.boundingBox()).width;
        await toggle.click();
        assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
        await settled();
        assert.ok((await sidebar.boundingBox()).width < expanded);
        assert.equal(await page.locator('#navigation').isVisible(), false);
        await page.screenshot({path:join(output,'standalone-collapsed.png')});
        await toggle.press('Enter');
        assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
        await settled();
        assert.equal((await sidebar.boundingBox()).width, expanded);
        await toggle.click();
        await page.setViewportSize({width:850,height:920});
        await page.locator('#open').click();
        await page.locator('#navigation').waitFor();
        assert.equal(await toggle.isVisible(), false);
        assert.ok(await page.locator('#content').evaluate(el => el.inert));
        await page.locator('#close').click();
        await page.setViewportSize({width:1440,height:920});
        await page.locator('#navigation').waitFor();
        assert.equal(await page.locator('#content').evaluate(el => el.inert), false);
        assert.ok(await original.evaluate(el => el.isConnected));
        assert.equal(await input.inputValue(), '原客户未保存的草稿');
        assert.equal(writes.length, 0);
        const account=frame.getByLabel('按接待企微号筛选');
        await account.selectOption('wwSynthetic:seller2');
        await count(5);
        assert.equal(await account.inputValue(),'wwSynthetic:seller2');
        await account.selectOption('');
        await count(5);
      }
      await click('展开其余 2 位');
      assert.equal(await card.locator('.review-person').count(),5);
      await card.locator('.review-person').filter({hasText:'周老师'}).click();
      await frame.locator('.chatTop h1').filter({hasText:'周老师'}).waitFor();
      await count(5);
      await click('返回名单');
      await frame.locator('.person').filter({hasText:'林校长'}).click();
      await frame.locator('.chatTop h1').filter({hasText:'林校长'}).waitFor();
      await input.waitFor();
      assert.equal(await input.inputValue(),'原客户未保存的草稿');
      await frame.locator('.search input').fill('林校长');
      await page.waitForTimeout(500);
      await card.locator('.review-person').filter({hasText:'周老师'}).click();
      await frame.locator('.chatTop h1').filter({hasText:'周老师'}).waitFor();
      assert.equal(await frame.locator('.search input').inputValue(),'林校长');
      const submit=async()=>{
        const result=page.waitForResponse(r=>r.url().endsWith('/quick-note'));
        await frame.locator('.v-submit').click();
        assert.equal((await result).status(),200);
      };
      await frame.locator('.sales-quick-chip').filter({hasText:'未接通'}).click();
      await submit();
      await count(5);
      await input.fill('已确认下周三沟通课程安排');
      await submit();
      await count(4);
      assert.deepEqual(writes, Array(2).fill('/sales/m-api/customers/'+ids.mine2+'/quick-note'));
      await page.screenshot({path:join(output,name+'-saved.png')});
      await click('返回名单');
      await card.locator('.review-person').first().waitFor();
      assert.doesNotMatch(await card.innerText(),/周老师/);
      storage.updateCustomer(ids.mine2,l=>({...l,events:l.events.map(e=>e.type==='attempt'?e:{...e,revokedAt:new Date(f.now()).toISOString()})}));
      await click('刷新');
      await count(5);
      const target=await card.locator('.review-text strong').first().innerText();
      const moved=storage.listCustomers().find(x=>x.body.name===target).body.id;
      storage.updateCustomer(moved,l=>({...l,owner:{id:f.people.peer}}));
      await card.locator('.review-person').first().click();
      await count(4,5);
      const peer=await f.issue(f.cookies.peer);
      const peerList=await f.send(path,f.cookies.peer,undefined,{token:peer.token});
      assert.deepEqual((await peerList.json()).items.map(item=>item.customerId),[moved]);
      assert.doesNotMatch(await card.innerText(),new RegExp(target));
      assert.equal(await frame.locator('.chatTop h1').innerText(),'周老师');
      f.advance(60000);
      await click('刷新');
      await card.getByText('进线资料还不完整',{exact:false}).or(card.getByText('暂时无法读取名单',{exact:false})).first().waitFor();
      assert.equal(await card.locator('.review-person,.review-count').count(),0);
      await page.screenshot({path:join(output,name+'-incomplete.png')});
      f.revoke();
      await click('重试');
      await card.waitFor({state:'hidden'});
      assert.ok(reads.length>0 && reads.every(([m,q,body])=>m==='GET'&&!q&&!body));
    }
    assert.equal(f.stats.model,0);
    assert.equal(f.stats.external,0);
    assert.deepEqual(errors,[]);
    console.log(name, 'OK', {reads:reads.length, writes:writes.length});
  } catch(err){
    if(page) {
      await page.screenshot({path:join(output,name+'-failure.png')}).catch(()=>{});
      for(const frame of page.frames())console.log((await frame.locator('body').innerText().catch(()=>'' )).slice(0,360));
    }
    throw err;
  } finally {
    try{await browser?.close()}finally{try{await proxy?.close()}finally{await f.close()}}
  }
}
for(const mode of process.argv.slice(2).length?process.argv.slice(2):['standalone','legacy','off'])
  await exercise(mode!=='legacy',mode!=='off');

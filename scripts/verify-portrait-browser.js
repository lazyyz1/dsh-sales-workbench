async (page) => {
  const origin = new URL(page.url()).origin;
  const frame = page.frameLocator('iframe[title="销售工作台"]');
  const portrait = frame.getByRole('tabpanel', { name: '画像' });
  const button = (name, root = frame) => root.getByRole('button', { name, exact: true });
  const stale = '画像待更新 · 有新资料尚未分析';
  const status = async () => (await page.request.get(origin + '/preview/portrait-acceptance-state')).json();
  const preview = async () => (await page.request.get(origin + '/sales/team-api/daily?view=customer-fill-preview&id=portrait-customer',
    { headers: { referer: origin + '/preview/app?scenario=PortraitAcceptance' } })).json();
  const valueOf = (result, name) => result.changes.find(item => item.field === name)?.value;
  const verify = (test, label) => { if (!test) throw new Error(label); };

  const initial = await status();
  verify(initial.count === 131 && initial.calls === 0, '请在新启动的画像验收预览运行脚本');
  await button('生成画像').click();
  await portrait.getByText('历史资料整理完成 · 131 / 131 条', { exact: true }).waitFor();
  verify((await portrait.innerText()).includes('本轮分析 120 条'), '本轮画像覆盖范围有误');
  await frame.getByRole('tab', { name: '资料', exact: true }).click();
  const profile = frame.getByRole('tabpanel', { name: '资料' });
  const details = await profile.innerText();
  verify(['星河培训学校', '2个校区；20名老师；300个学生', '2025 年300万'].every(text => details.includes(text)), '早期资料没有完整展示');

  async function changeBudget(value, expected) {
    await frame.locator('.conversation-head [data-command="detail"]').click();
    const drawer = frame.locator('.sales-detail-main');
    const summary = drawer.getByText('完整档案与修正', { exact: true });
    if (await summary.locator('..').getAttribute('open') === null) await summary.click();
    await button('修正资料', drawer).click();
    await drawer.locator('textarea[name="budget"]').fill(value);
    await button('保存修正', drawer).click();
    await drawer.getByText(expected, { exact: true }).first().waitFor();
    await drawer.getByText(stale, { exact: true }).waitFor();
    verify(await button('设为下一步', drawer).count() === 0, '客户卡仍然能采用旧建议');
    await button('关闭', drawer).click();
  }

  await changeBudget('2万', '2万 · 人工修正');
  await frame.getByRole('tab', { name: '画像', exact: true }).click();
  await button('更新画像').click();
  await portrait.getByText('2万', { exact: true }).waitFor();
  await portrait.getByText(stale, { exact: true }).waitFor({ state: 'hidden' });
  const filled = await preview();
  verify(valueOf(filled, '预算') === '2万' && valueOf(filled, '最新客户画像').includes('预算｜2万'), '飞书预览未显示人工预算');

  const cached = await status();
  await button('更新画像').click();
  await portrait.getByText('2万', { exact: true }).waitFor();
  const repeated = await status();
  verify(repeated.calls === cached.calls && repeated.facts === cached.facts, '重复分析增加了模型请求或事实');

  await changeBudget('', '已人工清空');
  await button('更新画像').click();
  await portrait.getByText('已人工清空', { exact: true }).waitFor();
  await portrait.getByText(stale, { exact: true }).waitFor({ state: 'hidden' });
  await page.reload();
  await portrait.getByText('已人工清空', { exact: true }).waitFor();
  const added = await page.request.post(origin + '/preview/portrait-acceptance-state');
  verify(added.ok(), '添加撤回采购消息失败');
  await button('刷新').click();
  await portrait.getByText(stale, { exact: true }).waitFor();
  const summary = valueOf(await preview(), '最新客户画像');
  verify(summary.includes('预算｜已人工清空') && summary.includes('分析待更新') && !summary.includes('5万'), '飞书预览仍有旧值');
  const end = await status();
  verify(end.count === 132 && end.writes === 0, '本地验收状态有误');
  return { initialMessages: 131, portraitWindow: 120, finalMessages: end.count,
    revisedBudget: '2万', manualClear: true, staleAfterNewMessage: true,
    repeatedAnalysisReused: true, modelFixtureCalls: end.calls, feishuWrites: end.writes };
}

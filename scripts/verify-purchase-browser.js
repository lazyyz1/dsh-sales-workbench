async (page) => {
  const origin = new URL(page.url()).origin;
  const frame = page.frameLocator('iframe[title="销售工作台"]');
  const item = frame.getByRole('region', { name: '购买事项评级', exact: true });
  const portrait = frame.getByRole('tabpanel', { name: '画像' });
  const button = (name, scope = frame) => scope.getByRole('button', { name, exact: true });
  const stats = async () => (await page.request.get(origin + '/preview/purchase-acceptance-state')).json();
  const verify = (pass, label) => { if (!pass) throw new Error(label); };
  const signal = (stage) => page.request.post(origin + '/preview/purchase-acceptance-state?stage=' + stage);
  const preview = async () => (await page.request.get(origin + '/sales/team-api/daily?view=customer-fill-preview&id=portrait-customer',
    { headers: { referer: origin + '/preview/app?scenario=PurchaseAcceptance' } })).json();
  const value = (diff, column) => diff.changes.find(change => change.field === column)?.value;
  const launch = await stats();
  verify(launch.count === 131 && launch.calls === 0, '请在新启动的购买事项预览运行');
  await button('生成画像').click();
  await item.getByText('AI · 建议 A 类 · 待采用', { exact: true }).waitFor();
  await portrait.getByText('历史资料整理完成 · 131 / 131 条', { exact: true }).waitFor();
  await frame.getByRole('tab', { name: '资料', exact: true }).click();
  const details = await frame.getByRole('tabpanel', { name: '资料' }).innerText();
  verify(details.includes('2个校区；20名老师；300个学生') && details.includes('2025 年300万'), '历史客户资料未完整展示');
  await frame.getByRole('tab', { name: '画像', exact: true }).click();

  async function budget(next, expected) {
    await button('修正事项资料', item).click();
    const dialog = frame.getByRole('dialog').filter({ hasText: '销售工作台' });
    await dialog.getByLabel('修正值（留空即人工清空）').fill(next);
    await button('保存', dialog).click();
    await item.getByText('预算 · ' + expected, { exact: true }).waitFor();
    await button('更新画像').click();
    await item.getByText('AI · 建议 A 类 · 待采用', { exact: true }).waitFor();
  }

  await budget('2万', '2万');
  const filled = await preview();
  verify(value(filled, '预算') === '2万' && value(filled, '最新客户画像').includes('预算｜2万'), '飞书预算和摘要未对齐');
  await budget('', '已人工清空');
  await page.reload();
  await item.getByText('预算 · 已人工清空', { exact: true }).waitFor();

  verify((await signal('complete')).ok(), '追加完整购买条件失败');
  await button('刷新').click();
  await item.getByText(/AI · 待复核/).waitFor();
  await button('更新画像').click();
  await item.getByText('AI · 建议 S 类 · 待采用', { exact: true }).waitFor();
  await button('采用建议', item).click();
  await item.getByText('当前生效 · S 类 · 人工采用建议', { exact: true }).waitFor();
  verify(value(await preview(), '正式评级')?.[0] === 'S', '飞书预览没有采用后的 S');

  verify((await signal('revise')).ok(), '报价变更场景导入失败');
  await button('刷新').click();
  await item.getByText(/AI · 待复核/).waitFor();
  await button('更新画像').click();
  await item.getByText('AI · 建议 A 类 · 待采用', { exact: true }).waitFor();
  await item.getByText('当前生效 · S 类 · 人工采用建议', { exact: true }).waitFor();
  verify((await signal('stop')).ok(), '追加停止联系场景失败');
  await button('刷新').click();
  await item.getByText('停止主动联系', { exact: true }).waitFor();
  await button('更新画像').click();
  await item.getByText('AI · 建议 A 类 · 待采用', { exact: true }).waitFor();
  const beforeRepeat = await stats();
  await item.getByText('上次评级 S · 待复核', { exact: true }).waitFor();
  await button('更新画像').click();
  await item.getByText('预算 · 已人工清空', { exact: true }).waitFor();
  const completed = await stats();
  verify(completed.calls === beforeRepeat.calls && completed.facts === beforeRepeat.facts && completed.writes === 0, '重复分析状态异常');
  const difference = await preview();
  verify(value(difference, '最新客户画像').includes('停止联系') &&
    value(difference, '最新客户画像').includes('预算｜已人工清空'), '飞书预览与档案或联系限制不一致');
  verify(await button('预览旧评级差异', item).count() === 0, '画像不应显示旧评级差异预览入口');
  return { initialMessages: launch.count, finalMessages: completed.count, receipt: 'A → S → 旧 S 保留、建议 A → 停止联系',
    manualBudget: '2万 → 已人工清空', repeatReused: true, feishuWrites: completed.writes };
}

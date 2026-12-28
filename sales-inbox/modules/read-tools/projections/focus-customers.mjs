const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function project(raw, context, args) {
  const totalPipeline = count(raw?.totalPipeline);
  const { new: fresh, contacting, proposal, appointed } = raw?.byStage ?? {};
  const stagesKnown = totalPipeline !== null && fresh + contacting + proposal + appointed === totalPipeline;
  const screenshotSuggested7d = count(raw?.screenshotSuggested7d);
  const uploadedMaterialCount = count(raw?.uploadedMaterialCount);
  const coverage = {
    pipeline: totalPipeline === null ? 'unavailable' : stagesKnown ? 'ok' : 'partial',
    screenshots: screenshotSuggested7d === null ? 'unavailable' : 'ok',
    materials: uploadedMaterialCount === null ? 'unavailable' : 'ok',
  };
  const bySales = [];
  if (args.groupBy === 'sales' && raw) {
    for (const row of raw.bySales) {
      if (!context.allowedPersonIds.has(row.personId)) continue;
      bySales.push({
        personId: row.personId, personName: typeof row.personName === 'string' ? row.personName : null,
        total: count(row.total), sCount: count(row.sCount), aCount: count(row.aCount),
        screenshotSuggested7d: screenshotSuggested7d === null ? null : count(row.screenshotSuggested7d),
        overduePipelineCount: count(row.overduePipelineCount),
      });
    }
  }
  return {
    status: !raw ? 'unavailable' : Object.values(coverage).every(s => s === 'ok') ? 'ok' : 'partial',
    coverage,
    data: {
      totalPipeline,
      byGrade: raw ? { S: count(raw.byGrade.S), A: count(raw.byGrade.A) } : null,
      byStage: stagesKnown ? { new: count(fresh), contacting: count(contacting),
        proposal: count(proposal), appointed: count(appointed) } : null,
      signals: {
        screenshotSuggested7d, uploadedMaterialCount,
        overduePipelineCount: count(raw?.overduePipelineCount),
        nonManualGradeCount: count(raw?.nonManualGradeCount),
        reviewDueOrDowngradedCount: count(raw?.reviewDueOrDowngradedCount),
        textOnlyLimitCount: count(raw?.textOnlyLimitCount),
      },
      bySales,
    },
    caveats: ['截图提示按最近一次确认时间计算，已入档材料按截图、录音、已核转录或粘贴聊天去重计户。'],
  };
}

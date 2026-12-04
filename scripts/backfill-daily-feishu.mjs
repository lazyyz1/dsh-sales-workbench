#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createWorkbenchCore } from '../sales-inbox/core/index.mjs';
import { readServiceConfig } from '../sales-inbox/service-config.mjs';

async function main() {
  const { values } = parseArgs({
    options: {
      'data-dir': { type: 'string', default: process.env.DSH_SALES_DATA_DIR || process.env.DSH_SALES_LAB_DATA || '' },
      config: { type: 'string', default: process.env.DSH_SALES_CORE_CONFIG || '' },
      from: { type: 'string', default: 'auto' },
      to: { type: 'string', default: 'auto' },
      'dry-run': { type: 'boolean', default: false },
      'max-per-batch': { type: 'string', default: '20' },
      'pacing-ms': { type: 'string', default: '150' },
    },
  });

  const dataDir = values['data-dir'];
  if (!dataDir) {
    console.error('用法：node scripts/backfill-daily-feishu.mjs --data-dir <数据目录> [--config <core.json>] [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--dry-run]');
    process.exit(1);
  }

  const fileConfig = values.config ? readServiceConfig(resolve(values.config)) : {};
  const { port: _port, proxyToken: _proxyToken, ...serviceOptions } = fileConfig;
  const silentLogger = { log() {}, warn() {}, error() {} };
  const core = createWorkbenchCore({
    dataDir: resolve(dataDir),
    config: {
      ...serviceOptions,
      workerHome: serviceOptions.workerHome || resolve(dataDir),
      prepareHost: false,
      syncDaemon: false,
      harnessEntry: false,
    },
    logger: silentLogger,
  });

  async function callDaily(method, query, body) {
    const handler = core.routes.get('/api/sales/daily');
    const req = new Request('http://127.0.0.1:3093/api/sales/daily' + query, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const res = await handler(req);
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || 'HTTP ' + res.status);
    return data;
  }

  try {
    const qs = new URLSearchParams({ view: 'backfill-preview' });
    if (values.from && values.from !== 'auto') qs.set('from', values.from);
    if (values.to && values.to !== 'auto') qs.set('to', values.to);
    const preview = await callDaily('GET', '?' + qs.toString());
    console.log(JSON.stringify({
      stage: 'preview',
      configured: preview.configured,
      earliestDate: preview.earliestDate,
      from: preview.from,
      to: preview.to,
      totalDays: preview.totalDays,
      totalRows: preview.totalRows,
      toUpload: preview.toUpload,
      alreadySynced: preview.alreadySynced,
      skippedLocked: preview.skippedLocked,
      people: preview.people.map(p => ({ name: p.name, total: p.total, toUpload: p.toUpload, synced: p.synced })),
    }));
    if (!preview.configured) {
      const setupRes = await core.routes.get('/api/sales/setup')(new Request('http://127.0.0.1:3093/api/sales/setup'));
      const setupData = await setupRes.json().catch(() => ({}));
      const feishuStep = (setupData.steps || []).find(s => s.id === 'tables' || s.id === 'feishu');
      console.error('FEISHU_DAILY_NOT_CONFIGURED', JSON.stringify({
        hasConfigPath: Boolean(values.config),
        steps: (setupData.steps || []).map(s => ({ id: s.id, status: s.status, detail: s.detail || s.message || '' })),
        feishuStep: feishuStep ? { id: feishuStep.id, status: feishuStep.status } : null,
      }));
      process.exitCode = 2;
    } else if (values['dry-run'] || preview.toUpload === 0) {
      console.log(JSON.stringify({ stage: 'done', dryRun: Boolean(values['dry-run']), uploaded: 0, alreadySynced: preview.alreadySynced }));
    } else {
      let cursor = preview.from;
      let totalUploaded = 0;
      let totalSkippedSynced = 0;
      let totalSkippedLocked = 0;
      let totalFailed = 0;
      const allErrors = [];
      const maxUploads = Math.max(1, Math.min(50, Number(values['max-per-batch']) || 20));
      const pacingMs = Math.max(0, Math.min(1000, Number(values['pacing-ms']) || 150));
      while (true) {
        const batch = await callDaily('POST', '', {
          action: 'daily-backfill',
          from: preview.from,
          to: preview.to,
          cursorDate: cursor,
          notify: false,
          maxUploads,
          pacingMs,
        });
        totalUploaded += batch.uploaded || 0;
        totalSkippedSynced += batch.skippedSynced || 0;
        totalSkippedLocked += batch.skippedLocked || 0;
        totalFailed += batch.failed || 0;
        if (Array.isArray(batch.errors)) allErrors.push(...batch.errors);
        console.log(JSON.stringify({
          stage: 'batch',
          cursor,
          nextDate: batch.nextDate,
          done: batch.done,
          uploaded: batch.uploaded,
          skippedSynced: batch.skippedSynced,
          skippedLocked: batch.skippedLocked,
          failed: batch.failed,
        }));
        if (batch.done || !batch.nextDate || (batch.nextDate === cursor && !batch.uploaded)) break;
        cursor = batch.nextDate;
      }
      console.log(JSON.stringify({
        stage: 'done',
        from: preview.from,
        to: preview.to,
        totalDays: preview.totalDays,
        uploaded: totalUploaded,
        skippedSynced: totalSkippedSynced,
        skippedLocked: totalSkippedLocked,
        failed: totalFailed,
        errors: allErrors.slice(0, 10),
      }));
      if (totalFailed > 0) process.exitCode = 1;
    }
  } finally {
    await core.stop();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main();

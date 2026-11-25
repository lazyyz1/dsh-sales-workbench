import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { createFollowupHarness, followupTools } from '../sales-inbox/followup-harness.mjs';
import { fixture, notesFor } from './fixtures/followup-data.mjs';
import { createFollowupBridgeRunner, createFollowupBridgeServer } from '../sales-inbox/followup-bridge.mjs';

const runtime = process.env.DSH_FOLLOWUP_TEST_RUNTIME;

test('H01: installed Harness runs the three tools and publishes the saved fixture with real business code', { skip: !runtime }, async t => {
  const runtimePackage = join(runtime, 'package.json');
  assert.ok(existsSync(runtimePackage), '测试需指定安装好的 Harness runtime');
  const require = createRequire(runtimePackage);
  const load = async name => import(pathToFileURL(require.resolve('@deepseek-ai/' + name)).href);
  const [{ Context }, sessions, projections, agents, llm, prompts, tools, loop] = await Promise.all(
    ['cordis', 'dsh-session', 'dsh-session-projection', 'dsh-agent', 'dsh-llm', 'dsh-system-prompt', 'dsh-tools', 'dsh-agent-loop'].map(load));
  const ctx = new Context();
  const route = { provider: 'followup-fixture', model: 'fixture-model' };
  const requests = [];
  const registeredCalls = [];
  const toolCalls = Object.values(followupTools);
  let context;
  class FixtureModel extends llm.LlmAdapter {
    async *stream(options) {
      requests.push(options);
      const name = toolCalls[requests.length - 1];
      if (!name) {
        yield { type: 'block-end', index: 0, block: { type: 'text', text: '已读取实际回执。' } };
        yield { type: 'finish', reason: { kind: 'stop' } };
        return;
      }
      const args = name === followupTools.save ? { inputVersion: context.inputVersion, notes: notesFor(context) } : {};
      yield { type: 'block-start', index: 0, blockType: 'tool-call' };
      yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'fixture-call-' + requests.length,
        name, arguments: JSON.stringify(args) } };
      yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
  }
  await ctx.plugin(sessions.default);
  await ctx.plugin(projections.default);
  await ctx.plugin(agents.default);
  await ctx.plugin(llm.default);
  await ctx.plugin(prompts.default);
  await ctx.plugin(tools.default);
  await ctx.plugin(loop.default, { agents: [] });
  ctx.provide('agentDefaultModel', { currentSelection: () => route });
  ctx.llm.registerAdapter([route.provider], new FixtureModel());
  ctx.tools.register({ name: 'fixture_forbidden', description: '其他工具', parameters: { type: 'object' },
    output: { schema: { type: 'object' }, render: () => [] }, execute() { assert.fail('不应进入其他工具'); } });
  const driver = createFollowupHarness(ctx);
  let env = fixture(t);
  const task = env.request();
  const active = env.service.claim(task.id);
  const act = stage => async (task, args, trace) => {
    registeredCalls.push({ task: task.id, stage, args, ...trace });
    const result = await env.service.service[stage](task, args, trace);
    if (stage === 'context') context = result;
    return result;
  };
  assert.equal(driver.status().ready, true);
  const receipt = await driver.run(active, {
    context: act('context'), save: act('save'), result: act('result'),
  }, AbortSignal.timeout(8000));
  env.service.finish(active, '', receipt);
  assert.deepEqual(registeredCalls.map(item => item.stage), ['context', 'save', 'result']);
  assert.ok(registeredCalls.every(item => item.sessionId === receipt.sessionId && item.callId));
  assert.ok(requests.every(request => !JSON.stringify(request.tools).includes('fixture_forbidden')));
  assert.equal(env.view().sync.synced, true);
  assert.equal(env.view().sync.document.version, env.view().version);
  assert.equal(env.view().sync.table.version, env.view().version);
  assert.equal(ctx.agents.get(receipt.sessionId), undefined);
  const proof = { runtime: require('@deepseek-ai/dsh/package.json').version, entry: 'agents.create/followup/whenIdle',
    sessionId: receipt.sessionId, calls: registeredCalls.map(({ tool, callId }) => ({ tool, callId })), fixtureModel: route.model,
    version: env.view().version, documentVersion: env.view().sync.document.version, rowVersion: env.view().sync.table.version };
  const proofDir = process.env.DSH_FOLLOWUP_PROOF_DIR;
  if (proofDir) {
    mkdirSync(proofDir, { recursive: true });
    const document = [...env.api.documents.values()][0];
    writeFileSync(join(proofDir, '示例客户跟进档案.md'), '# 合成客户档案预览\n\n' +
      document.blocks.map(item => item.text).join('\n\n') + '\n', 'utf8');
    writeFileSync(join(proofDir, 'harness-fixture-receipt.json'), JSON.stringify(proof, null, 2) + '\n', 'utf8');
  }
  console.log(JSON.stringify(proof));

  requests.length = 0;
  env = fixture(t);
  const bridgeTask = env.request();
  const token = 'fixture-bridge-credential-at-least-thirtytwo';
  const bridge = createFollowupBridgeServer({ token, worker: env.service });
  const runner = createFollowupBridgeRunner({
    address: 'http://127.0.0.1:9099', token, interval: 30000,
    fetchImpl: (url, init) => bridge(new Request(url, init)),
    harness: { status: driver.status, run: (task, callbacks, signal) => driver.run(task, {
      ...callbacks, async context(...args) { context = await callbacks.context(...args); return context; },
    }, signal) },
  });
  runner.start();
  await runner.tick();
  await runner.stop();
  assert.equal(env.view().sync.synced, true);
  const adopted = env.service.source.tasks.get(bridgeTask.id);
  assert.ok(adopted.harness.sessionId.startsWith('followup-'));
  assert.equal(adopted.trace.length, 3);

  // This is the real ToolRuntime pre-body policy, not a fake save function.
  ctx.tools.guard(exec => exec.name === followupTools.save ? '测试策略拦截档案保存' : undefined);
  requests.length = 0;
  registeredCalls.length = 0;
  env = fixture(t);
  const denied = env.service.claim(env.request().id);
  const blocked = await driver.run(denied, { context: act('context'), save: act('save'), result: act('result') }, AbortSignal.timeout(8000));
  env.service.finish(denied, '', blocked);
  assert.ok(blocked.failures.some(item => item.tool === followupTools.save));
  assert.ok(!registeredCalls.some(item => item.stage === 'save'));
  assert.equal(env.view().task.state, 'failed');
  assert.match(env.view().task.issue, /工具未通过/);
  assert.equal(env.view().version, null);
  await ctx.fiber.dispose();
});

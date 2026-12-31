import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dist = process.env.PI_CODING_AGENT_DIST;
const extension = fileURLToPath(new URL('../optional/pi-openai-accounts/index.ts', import.meta.url));
const ids = Array.from({ length: 4 }, (_, i) => `openai-account-${i + 1}`);

test('Pi native OAuth login, persistence, refresh, Responses routing and logout are provider-scoped', async (t) => {
  assert.ok(dist, 'Set PI_CODING_AGENT_DIST to the installed pi-coding-agent/dist path');
  const load = (path) => import(pathToFileURL(join(dist, path)).href);
  const { loadExtensions } = await load('core/extensions/loader.js');
  const { ModelRuntime } = await load('core/model-runtime.js');
  const { ModelRegistry } = await load('core/model-registry.js');
  const { InteractiveMode } = await load('modes/interactive/interactive-mode.js');
  const dir = await mkdtemp(join(process.env.TMPDIR || (process.platform === 'android' ? homedir() : tmpdir()), 'pi-openai-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  t.after(() => {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  });
  const authPath = join(dir, 'auth.json');
  const original = Object.fromEntries(['openai', 'openai-codex'].map((id) => [id, {
    type: 'oauth', access: `mock-${id}`, refresh: `mock-refresh-${id}`, expires: Date.now() + 3_600_000,
  }]));
  await writeFile(authPath, JSON.stringify(original), { mode: 0o600 });
  const saved = async () => JSON.parse(await readFile(authPath, 'utf8'));
  t.mock.method(globalThis, 'fetch', async (url, { body }) => {
    assert.equal(String(url), 'https://auth.openai.com/api/accounts/oauth/token');
    const grant = body.get('grant_type');
    const id = body.get('client_id').replace('mock-client-', '');
    assert.ok(ids.includes(id));
    if (grant === 'authorization_code') assert.equal(body.get('code'), `mock-code-${id}`);
    else {
      assert.equal(grant, 'refresh_token');
      assert.equal(body.get('refresh_token'), `mock-refresh-${id}`);
    }
    const suffix = grant === 'refresh_token' ? '-rotated' : '';
    return Response.json({ access_token: `mock-access-${id}${suffix}`, refresh_token: `mock-refresh-${id}${suffix}`,
      expires_in: grant === 'authorization_code' && id === ids[0] ? 120 : 3600,
      id_token: 'mock-unused', scope: 'chatgpt.tokens.use.direct' });
  });

  let rename;
  async function boot(count) {
    const previous = process.env.PI_OPENAI_ACCOUNT_COUNT;
    if (count === undefined) delete process.env.PI_OPENAI_ACCOUNT_COUNT;
    else process.env.PI_OPENAI_ACCOUNT_COUNT = count;
    try {
      const loaded = await loadExtensions([extension], dir);
      assert.deepEqual(loaded.errors, []);
      const runtime = await ModelRuntime.create({ authPath, modelsPath: null });
      for (const { provider } of loaded.runtime.pendingNativeProviderRegistrations) runtime.registerNativeProvider(provider);
      loaded.runtime.registerNativeProvider = (provider) => runtime.registerNativeProvider(provider);
      const handler = loaded.extensions[0].commands.get('openai-account-name').handler;
      rename = (args) => handler(args, { modelRegistry: new ModelRegistry(runtime), ui: { notify() {} } });
      await runtime.refresh({ allowNetwork: false });
      return runtime;
    } finally {
      if (previous === undefined) delete process.env.PI_OPENAI_ACCOUNT_COUNT;
      else process.env.PI_OPENAI_ACCOUNT_COUNT = previous;
    }
  }
  const ui = (modelRuntime) => ({ session: { modelRuntime } });
  assert.deepEqual((await boot('2')).getProviders().filter((p) => ids.includes(p.id)).map((p) => p.id), ids.slice(0, 2));
  let runtime = await boot();
  const menu = InteractiveMode.prototype.getLoginProviderOptions.call(ui(runtime), 'oauth');
  assert.deepEqual(menu.filter((option) => ids.includes(option.id)).map((option) => option.id).sort(), ids);
  await rename('1 Not signed in');
  assert.equal(runtime.getProvider(ids[0]).name, 'OpenAI Main');
  for (const id of ids) {
    assert.deepEqual(await runtime.getAvailable(id), []);
    const before = await saved();
    let authUrl;
    await runtime.login(id, 'oauth', {
      notify(event) { if (event.type === 'auth_url') authUrl = new URL(event.url); },
      async prompt({ placeholder }) {
        const callback = new URL(placeholder);
        callback.search = new URLSearchParams({ code: `mock-code-${id}`, client_id: `mock-client-${id}`, state: authUrl.searchParams.get('state') });
        return callback.href;
      },
    }, { getDeviceId: () => '00000000-0000-4000-8000-000000000001' });
    const after = await saved();
    assert.equal(after[id].access, `mock-access-${id}`);
    delete after[id];
    assert.deepEqual(after, before);
    assert.ok((await runtime.getAvailable(id)).length > 0);
  }

  const beforeRename = await saved();
  await rename('openai-account-1 My Main Account');
  assert.equal(runtime.getProvider(ids[0]).name, 'OpenAI My Main Account');
  assert.equal(runtime.getProvider(ids[1]).name, 'OpenAI Shared');
  assert.match(runtime.getProvider(ids[0]).getModels()[0].label, /^My Main Account/);
  assert.deepEqual(await saved(), beforeRename);

  // Fresh CLI process discovers models from disk; no live credentials or network.
  const output = execFileSync('pi', ['--agent-dir', dir, '-ne', '-e', extension, '--list-models', 'openai-account'], {
    env: { ...process.env, PI_OFFLINE: '1', PI_OPENAI_ACCOUNT_COUNT: '4' }, encoding: 'utf8',
  });
  for (const id of ids) assert.match(output, new RegExp(id));
  runtime = await boot();
  assert.equal(runtime.getProvider(ids[0]).name, 'OpenAI My Main Account');
  await rename('1 --reset');
  assert.equal(runtime.getProvider(ids[0]).name, 'OpenAI Main');
  assert.deepEqual(await saved(), beforeRename);
  const beforeRefresh = await saved();
  for (const [i, id] of ids.entries()) {
    const model = (await runtime.getAvailable(id)).find((m) => m.reasoning && (m.thinkingLevelMap?.low ?? 'low') !== null);
    assert.ok(model);
    const options = {
      reasoning: 'low', reasoningEffort: 'low', maxTokens: 512, temperature: 0.5,
      onPayload(_body, selected) { assert.equal(selected.provider, id); },
      onResponse(_response, selected) { assert.equal(selected.provider, id); },
      onProviderStreamEvent(_event, selected) { assert.equal(selected.provider, id); },
      async fetch(url, init) {
        assert.equal(String(url), 'https://api.openai.com/v1/responses');
        assert.equal(new Headers(init.headers).get('authorization'), `Bearer mock-access-${id}${i === 0 ? '-rotated' : ''}`);
        const payload = JSON.parse(init.body);
        assert.equal(payload.max_output_tokens, undefined);
        assert.equal(payload.temperature, undefined);
        assert.equal(payload.reasoning.effort, model.thinkingLevelMap?.low ?? 'low');
        assert.equal(payload.tools[0].name, 'example');
        const item = { id: 'fc_test', type: 'function_call', call_id: 'call_test', name: 'example', arguments: '{}' };
        const events = [
          { type: 'response.output_item.added', output_index: 0, item: { ...item, arguments: '' } },
          { type: 'response.output_item.done', output_index: 0, item },
          { type: 'response.completed', response: { status: 'completed', output: [item] } },
        ];
        return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
      },
    };
    const context = { messages: [{ role: 'user', content: 'Use the example tool.', timestamp: Date.now() }],
      tools: [{ name: 'example', description: 'Test tool', parameters: { type: 'object', properties: {} } }] };
    const stream = i % 2 ? runtime.stream(model, context, options) : runtime.streamSimple(model, context, options);
    for await (const event of stream) assert.equal((event.partial ?? event.message ?? event.error).provider, id);
    const result = await stream.result();
    assert.equal(result.stopReason, 'toolUse', result.errorMessage);
    assert.equal(result.content[0].name, 'example');
  }
  const afterRefresh = await saved();
  assert.equal(afterRefresh[ids[0]].refresh, `mock-refresh-${ids[0]}-rotated`);
  delete beforeRefresh[ids[0]];
  delete afterRefresh[ids[0]];
  assert.deepEqual(afterRefresh, beforeRefresh);
  await runtime.logout(ids[0]);
  assert.deepEqual(await saved(), beforeRefresh);
  assert.deepEqual(await runtime.getAvailable(ids[0]), []);
  assert.ok((await runtime.getAvailable(ids[1])).length);
  assert.ok(!(await InteractiveMode.prototype.getLogoutProviderOptions.call(ui(runtime))).some((p) => p.id === ids[0]));
});

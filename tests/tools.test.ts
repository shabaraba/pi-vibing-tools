import assert from 'node:assert/strict';
import test, { beforeEach } from 'node:test';
import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import extension from '../src/index.ts';
import { childArgs, childEnv, isSubagent, taskTool } from '../src/task_tool.ts';
import { todoWriteTool } from '../src/todo_tool.ts';
import type { ToolRegistrar, ToolResult } from '../src/types.ts';

interface FakePi extends ToolRegistrar {
  tools: string[];
  start: () => void;
}

function fakePi(initial: string[] = []): FakePi {
  const all = initial.map((name) => ({ name }));
  const handlers: (() => unknown)[] = [];
  let started = false;
  const assertStarted = (action: string) => {
    if (!started) throw new Error(`${action} is unavailable during extension loading`);
  };
  const pi: FakePi = {
    tools: [],
    getAllTools() {
      assertStarted('getAllTools');
      return all;
    },
    registerTool(tool) {
      assertStarted('registerTool');
      const name = (tool as { name: string }).name;
      pi.tools.push(name);
      all.push({ name });
    },
    on(event, handler) {
      if (event === 'session_start') handlers.push(handler);
      return () => {};
    },
    start() {
      started = true;
      for (const handler of handlers) handler();
    },
  };
  return pi;
}

const ENV_VARS = [
  'VIBING_PI_SUBAGENT',
  'VIBING_PI_BIN',
  'VIBING_PI_BRIDGE',
  'VIBING_PI_MCP_SERVERS',
  'SEARXNG_URL',
  'BRAVE_SEARCH_API_KEY',
  'TAVILY_API_KEY',
  'PI_VIBING_WEB_SEARCH',
  'VIBING_PI_WEB_SEARCH',
];

beforeEach(() => {
  for (const name of ENV_VARS) delete process.env[name];
});

test('registers all four tools when nothing is registered yet', () => {
  process.env.SEARXNG_URL = 'http://127.0.0.1:1';
  const pi = fakePi();
  extension(pi);
  pi.start();
  assert.deepEqual(pi.tools, ['web_fetch', 'web_search', 'todo_write', 'task']);
});

test('defers registration to session_start, when getAllTools becomes available', () => {
  process.env.SEARXNG_URL = 'http://127.0.0.1:1';
  const pi = fakePi();
  extension(pi);
  assert.deepEqual(pi.tools, []);
  pi.start();
  assert.deepEqual(pi.tools, ['web_fetch', 'web_search', 'todo_write', 'task']);
});

test('skips every tool another extension registered first', () => {
  process.env.SEARXNG_URL = 'http://127.0.0.1:1';
  const pi = fakePi(['web_fetch', 'web_search', 'todo_write', 'task']);
  extension(pi);
  pi.start();
  assert.deepEqual(pi.tools, []);
});

test('skips only the tools that are already registered', () => {
  process.env.SEARXNG_URL = 'http://127.0.0.1:1';
  const pi = fakePi(['web_fetch', 'task']);
  extension(pi);
  pi.start();
  assert.deepEqual(pi.tools, ['web_search', 'todo_write']);
});

test('does not register web_search without a provider', () => {
  const pi = fakePi();
  extension(pi);
  pi.start();
  assert.deepEqual(pi.tools, ['web_fetch', 'todo_write', 'task']);
});

test('a subagent registers the web tools but neither task nor todo_write', () => {
  process.env.VIBING_PI_SUBAGENT = '1';
  process.env.SEARXNG_URL = 'http://127.0.0.1:1';
  const pi = fakePi();
  extension(pi);
  pi.start();
  assert.equal(isSubagent(), true);
  assert.deepEqual(pi.tools, ['web_fetch', 'web_search']);
});

test('todo_write replaces the list, defaults activeForm and rejects a bad status', async () => {
  const result = await todoWriteTool.execute('1', {
    todos: [
      { content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' },
      { content: 'Ship', status: 'pending' },
    ],
  });
  assert.equal(result.details.todos[1].activeForm, 'Ship');
  assert.match(result.content[0].text, /\[~\] Write tests\n\[ \] Ship/);
  await assert.rejects(
    todoWriteTool.execute('2', { todos: [{ content: 'x', status: 'done', activeForm: 'x' }] }),
    /status must be one of/
  );
});

test('child args start the child without an extension outside vibing.nvim', () => {
  const args = childArgs({ description: 'd', prompt: 'find it' }, undefined);
  assert.ok(!args.includes('--extension'));
  assert.deepEqual(args.slice(0, 3), ['--mode', 'json', '--no-session']);
  assert.deepEqual(args.slice(-2), ['--', 'find it']);
});

test('child args pass VIBING_PI_BRIDGE as the extension', () => {
  process.env.VIBING_PI_BRIDGE = '/bridge/index.ts';
  const args = childArgs({ description: 'd', prompt: 'find it' }, undefined);
  assert.deepEqual(args.slice(3, 5), ['--extension', '/bridge/index.ts']);
});

test('explore gets read-only tools plus the web tools', () => {
  const args = childArgs(
    { description: 'd', prompt: 'p', subagent_type: 'explore' },
    undefined
  );
  assert.equal(args[args.indexOf('--tools') + 1], 'read,grep,find,ls,web_fetch,web_search');
});

test('general and the default do not restrict tools', () => {
  assert.ok(!childArgs({ description: 'd', prompt: 'p' }, undefined).includes('--tools'));
  assert.ok(
    !childArgs({ description: 'd', prompt: 'p', subagent_type: 'general' }, undefined).includes(
      '--tools'
    )
  );
});

test('child args forward the parent model', () => {
  const args = childArgs({ description: 'd', prompt: 'p' }, { provider: 'p', id: 'm' });
  assert.deepEqual(args.slice(args.indexOf('--provider'), args.indexOf('--provider') + 4), [
    '--provider',
    'p',
    '--model',
    'm',
  ]);
});

test('child env marks the child as a subagent with no MCP servers', () => {
  const env = childEnv({ KEEP: '1', VIBING_PI_MCP_SERVERS: '{"a":1}' });
  assert.equal(env.VIBING_PI_SUBAGENT, '1');
  assert.equal(env.VIBING_PI_MCP_SERVERS, '');
  assert.equal(env.KEEP, '1');
});

function stubPi(script: string): string {
  const path = join(mkdtempSync(join(tmpdir(), 'pi-vibing-tools-stub-')), 'pi');
  writeFileSync(path, `#!/bin/sh\n${script}\n`);
  chmodSync(path, 0o755);
  return path;
}

const ANSWER_EVENTS = `cat <<'EOF'
{"type":"tool_execution_start","toolCallId":"1","toolName":"grep"}
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"draft"}]}}
{"type":"tool_execution_start","toolCallId":"2","toolName":"read"}
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"the answer"}]}}
EOF`;

test('task returns the last assistant text of the child and counts its tool calls', async () => {
  process.env.VIBING_PI_BIN = stubPi(ANSWER_EVENTS);
  const updates: ToolResult<unknown>[] = [];
  const result = await taskTool.execute(
    't',
    { description: 'look', prompt: 'p' },
    undefined,
    (update) => updates.push(update),
    {}
  );
  assert.equal(result.content[0].text, 'the answer');
  assert.equal(result.details.toolCalls, 2);
  assert.ok(updates.length >= 1);
});

test('task starts the child without --extension outside vibing.nvim', async () => {
  process.env.VIBING_PI_BIN = stubPi(`
found=0
for arg in "$@"; do
  if [ "$arg" = '--extension' ]; then found=1; fi
done
if [ "$found" = '1' ]; then
  echo "unexpected --extension" >&2
  exit 7
fi
cat <<'EOF'
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"no bridge"}]}}
EOF
`);
  const result = await taskTool.execute(
    't',
    { description: 'd', prompt: 'p' },
    undefined,
    undefined,
    {}
  );
  assert.equal(result.content[0].text, 'no bridge');
});

test('task starts the child with the bridge when VIBING_PI_BRIDGE is set', async () => {
  process.env.VIBING_PI_BRIDGE = '/bridge/index.ts';
  process.env.VIBING_PI_BIN = stubPi(`
found=0
previous=''
for arg in "$@"; do
  if [ "$previous" = '--extension' ] && [ "$arg" = '/bridge/index.ts' ]; then found=1; fi
  previous=$arg
done
if [ "$found" != '1' ]; then
  echo "missing bridge" >&2
  exit 8
fi
cat <<'EOF'
{"type":"message_end","message":{"role":"assistant","content":[{"type":"text","text":"with bridge"}]}}
EOF
`);
  const result = await taskTool.execute(
    't',
    { description: 'd', prompt: 'p' },
    undefined,
    undefined,
    {}
  );
  assert.equal(result.content[0].text, 'with bridge');
});

test('task reports the child failure instead of an empty answer', async () => {
  process.env.VIBING_PI_BIN = stubPi('echo "no key" >&2; exit 3');
  await assert.rejects(
    taskTool.execute('t', { description: 'd', prompt: 'p' }, undefined, undefined, {}),
    /exit 3.*no key/s
  );
});

test('task kills the child when the call is aborted', { timeout: 5000 }, async () => {
  process.env.VIBING_PI_BIN = stubPi('exec sleep 30');
  const controller = new AbortController();
  const pending = taskTool.execute(
    't',
    { description: 'd', prompt: 'p' },
    controller.signal,
    undefined,
    {}
  );
  setTimeout(() => controller.abort(), 100);
  await assert.rejects(pending, /Cancelled/);
});

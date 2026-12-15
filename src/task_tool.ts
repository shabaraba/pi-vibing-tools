import { spawn } from 'node:child_process';
import type { ModelRef, ToolDefinition, ToolUpdate } from './types.ts';

export const SUBAGENT_VAR = 'VIBING_PI_SUBAGENT';
const BIN_VAR = 'VIBING_PI_BIN';
const BRIDGE_VAR = 'VIBING_PI_BRIDGE';

const EXPLORE_TOOLS = 'read,grep,find,ls,web_fetch,web_search';
const SUBAGENT_TYPES = ['general', 'explore'] as const;
type SubagentType = (typeof SUBAGENT_TYPES)[number];

export interface TaskParams {
  description: string;
  prompt: string;
  subagent_type?: SubagentType;
}

interface TaskDetails {
  toolCalls: number;
  subagent_type: SubagentType;
}

export function isSubagent(): boolean {
  return process.env[SUBAGENT_VAR] === '1';
}

export function childArgs(
  params: TaskParams,
  model: ModelRef | undefined,
  bridge = process.env[BRIDGE_VAR]
): string[] {
  const args = ['--mode', 'json', '--no-session'];
  if (bridge) args.push('--extension', bridge);
  if (model?.provider && model.id) args.push('--provider', model.provider, '--model', model.id);
  if (params.subagent_type === 'explore') args.push('--tools', EXPLORE_TOOLS);
  args.push('--', params.prompt);
  return args;
}

export function childEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return { ...base, [SUBAGENT_VAR]: '1', VIBING_PI_MCP_SERVERS: '' };
}

function assistantText(message: any): string {
  if (!Array.isArray(message?.content)) return '';
  return message.content
    .filter((block: any) => block?.type === 'text' && typeof block.text === 'string')
    .map((block: any) => block.text)
    .join('');
}

export class ChildStream {
  finalText = '';
  toolCalls = 0;
  failure = '';
  private buffer = '';

  push(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      this.line(this.buffer.slice(0, newline));
      this.buffer = this.buffer.slice(newline + 1);
    }
  }

  private line(raw: string): void {
    let event: any;
    try {
      event = JSON.parse(raw);
    } catch {
      return;
    }
    if (event.type === 'tool_execution_start') this.toolCalls += 1;
    if (event.type === 'message_end' && event.message?.role === 'assistant') {
      const text = assistantText(event.message);
      if (text) this.finalText = text;
      this.failure =
        event.message.stopReason === 'error' ? String(event.message.errorMessage ?? 'error') : '';
    }
  }
}

function runChild(
  params: TaskParams,
  model: ModelRef | undefined,
  signal?: AbortSignal,
  onUpdate?: ToolUpdate
) {
  return new Promise<{ stream: ChildStream; code: number | null; stderr: string }>(
    (resolve, reject) => {
      const stream = new ChildStream();
      let stderr = '';
      const child = spawn(process.env[BIN_VAR] || 'pi', childArgs(params, model), {
        env: childEnv(process.env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      const stop = () => child.kill('SIGTERM');
      signal?.addEventListener('abort', stop, { once: true });
      child.stdout.on('data', (chunk) => {
        const before = stream.toolCalls;
        stream.push(String(chunk));
        if (stream.toolCalls !== before) {
          onUpdate?.({
            content: [
              { type: 'text', text: `${params.description}: ${stream.toolCalls} tool calls` },
            ],
            details: { toolCalls: stream.toolCalls },
          });
        }
      });
      child.stderr.on('data', (chunk) => {
        stderr += String(chunk);
      });
      child.on('error', reject);
      const finish = (code: number | null) => {
        signal?.removeEventListener('abort', stop);
        resolve({ stream, code, stderr });
      };
      child.on('close', finish);
      child.on('exit', (code) => {
        if (signal?.aborted) finish(code);
      });
    }
  );
}

export const taskTool: ToolDefinition<TaskParams, TaskDetails> = {
  name: 'task',
  label: 'task',
  description:
    'Delegate a self-contained job to a subagent that runs in its own context window and returns ' +
    'only its final answer. Use it for broad searches or investigations whose intermediate output ' +
    'would clutter this conversation. The subagent knows nothing of this conversation, so the ' +
    'prompt must state the goal, the relevant paths and what the answer should contain. ' +
    '`explore` is read-only; `general` has the full tool set.',
  promptSnippet: 'Run a subagent in a separate context',
  promptGuidelines: [
    'Use task for open-ended searches across many files; do not use it for a lookup of one known file.',
  ],
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'A short label, 3-5 words' },
      prompt: { type: 'string', description: 'The complete brief for the subagent' },
      subagent_type: {
        type: 'string',
        enum: [...SUBAGENT_TYPES],
        description: 'Defaults to general',
      },
    },
    required: ['description', 'prompt'],
  },
  async execute(_toolCallId, params, signal, onUpdate, ctx) {
    const { stream, code, stderr } = await runChild(params, ctx?.model, signal, onUpdate);
    if (signal?.aborted) throw new Error('Cancelled');
    if (!stream.finalText) {
      throw new Error(
        stream.failure ||
          `subagent produced no answer (exit ${String(code)}): ${stderr.trim().slice(-500)}`
      );
    }
    return {
      content: [{ type: 'text', text: stream.finalText }],
      details: { toolCalls: stream.toolCalls, subagent_type: params.subagent_type ?? 'general' },
    };
  },
};

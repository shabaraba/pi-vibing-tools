import { registerToolIfAbsent } from './registration.ts';
import { isSubagent, taskTool } from './task_tool.ts';
import { todoWriteTool } from './todo_tool.ts';
import { webFetchTool } from './web_fetch.ts';
import { createWebSearchTool, resolveProvider } from './web_search.ts';
import type { ToolRegistrar } from './types.ts';

function registerTools(pi: ToolRegistrar): void {
  registerToolIfAbsent(pi, webFetchTool);

  const provider = resolveProvider();
  if (provider) registerToolIfAbsent(pi, createWebSearchTool(provider));

  if (!isSubagent()) {
    registerToolIfAbsent(pi, todoWriteTool);
    registerToolIfAbsent(pi, taskTool);
  }
}

export default function (pi: ToolRegistrar): void {
  pi.on('session_start', () => registerTools(pi));
}

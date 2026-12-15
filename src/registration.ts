import type { ToolRegistrar } from './types.ts';

export function registerToolIfAbsent(pi: ToolRegistrar, tool: { name: string }): void {
  if (pi.getAllTools().some((candidate) => candidate.name === tool.name)) return;
  pi.registerTool(tool);
}

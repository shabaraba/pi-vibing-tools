export interface TextContent {
  type: 'text';
  text: string;
}

export interface ToolResult<Details> {
  content: TextContent[];
  details: Details;
}

export type ToolUpdate = (partial: ToolResult<unknown>) => void;

export interface ModelRef {
  provider?: string;
  id?: string;
}

export interface ToolContext {
  model?: ModelRef;
}

export interface ToolDefinition<Params, Details> {
  name: string;
  label: string;
  description: string;
  promptSnippet?: string;
  promptGuidelines?: readonly string[];
  parameters: Record<string, unknown>;
  execute(
    toolCallId: string,
    params: Params,
    signal?: AbortSignal,
    onUpdate?: ToolUpdate,
    ctx?: ToolContext
  ): Promise<ToolResult<Details>>;
}

export interface ToolRegistrar {
  registerTool(tool: unknown): void;
  getAllTools(): { name: string }[];
  on(event: string, handler: () => unknown): unknown;
}

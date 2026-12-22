#!/usr/bin/env node
// @effect-diagnostics nodeBuiltinImport:off globalConsole:off globalFetch:off globalDate:off
/** Opt-in live Leaseline schema & routing check (`RUN_LIVE_LEASELINE=1`). */
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { Tool } from "effect/ai";

import {
  advertisedJsonSchema,
  canonicalizeJsonSchema,
} from "../../apps/server/src/mcp/advertisedJsonSchema.ts";
import { AttachmentToolkit } from "../../apps/server/src/mcp/toolkits/attachment/tools.ts";
import { DeviceToolkit } from "../../apps/server/src/mcp/toolkits/device/tools.ts";
import { EnvironmentToolkit } from "../../apps/server/src/mcp/toolkits/environment/tools.ts";
import { FeedbackToolkit } from "../../apps/server/src/mcp/toolkits/feedback/tools.ts";
import { HtmlToolkit } from "../../apps/server/src/mcp/toolkits/html/tools.ts";
import { IssuesToolkit } from "../../apps/server/src/mcp/toolkits/issues/tools.ts";
import { MessageToolkit } from "../../apps/server/src/mcp/toolkits/message/tools.ts";
import { OrchestratorToolkit } from "../../apps/server/src/mcp/toolkits/orchestrator/tools.ts";
import { PreviewToolkit } from "../../apps/server/src/mcp/toolkits/preview/tools.ts";
import { PreviewControlsToolkit } from "../../apps/server/src/mcp/toolkits/previewControls/tools.ts";
import { ProjectToolkit } from "../../apps/server/src/mcp/toolkits/project/tools.ts";
import { PullRequestsToolkit } from "../../apps/server/src/mcp/toolkits/pullRequests/tools.ts";
import { ThemeToolkit } from "../../apps/server/src/mcp/toolkits/theme/tools.ts";
import { ThreadToolkit } from "../../apps/server/src/mcp/toolkits/thread/tools.ts";
import { ToolSearchToolkit } from "../../apps/server/src/mcp/toolkits/toolSearch/tools.ts";
import { WorkflowToolkit } from "../../apps/server/src/mcp/toolkits/workflow/tools.ts";
import { WorktreeToolkit } from "../../apps/server/src/mcp/toolkits/worktree/tools.ts";

const DEFAULT_MODELS = [
  "deepseek-v4.1-flash-1017",
  "grok-4.7",
  "solar-pro-4",
  "solar-mini-4.5",
] as const;

interface OpenAiToolDef {
  readonly type: "function";
  readonly function: {
    readonly name: string;
    readonly description: string;
    readonly parameters: Record<string, unknown>;
  };
}

interface ChatCompletionToolCall {
  readonly id?: string;
  readonly type?: string;
  readonly function?: {
    readonly name?: string;
    readonly arguments?: string;
  };
}

interface ChatCompletionResponse {
  readonly choices?: ReadonlyArray<{
    readonly message?: {
      readonly content?: string | null;
      readonly tool_calls?: ReadonlyArray<ChatCompletionToolCall>;
    };
  }>;
  readonly error?: { readonly message?: string };
}

interface LeaselineCredentials {
  readonly baseURL: string;
  readonly apiKey: string;
}

const loadLeaselineCredentials = (): LeaselineCredentials => {
  const envUrl = process.env.LEASELINE_BASE_URL?.trim();
  const envKey = process.env.LEASELINE_API_KEY?.trim();
  if (envUrl && envKey) {
    return { baseURL: envUrl.replace(/\/+$/u, ""), apiKey: envKey };
  }
  const configPath = NodePath.join(NodeOS.homedir(), ".config", "opencode", "opencode.json");
  const raw = JSON.parse(NodeFS.readFileSync(configPath, "utf8")) as {
    providers?: {
      leaseline?: {
        settings?: { baseURL?: string; apiKey?: string };
      };
    };
  };
  const settings = raw.providers?.leaseline?.settings;
  if (!settings?.baseURL || !settings?.apiKey) {
    throw new Error("Leaseline credentials not found in ~/.config/opencode/opencode.json.");
  }
  return {
    baseURL: settings.baseURL.replace(/\/+$/u, ""),
    apiKey: settings.apiKey,
  };
};

const toOpenAiTool = (tool: Tool.Any): OpenAiToolDef => ({
  type: "function",
  function: {
    name: tool.name,
    description: Tool.getDescription(tool) ?? "",
    parameters: advertisedJsonSchema(tool) as Record<string, unknown>,
  },
});

const toolCallOpenAiDef: OpenAiToolDef = {
  type: "function",
  function: {
    name: "tool_call",
    description:
      "Invoke a deferred T3 Code MCP tool by exact name (find names and schemas with tool_search first). Do not invoke tool_search or tool_call.",
    parameters: canonicalizeJsonSchema({
      type: "object",
      properties: {
        name: { type: "string", description: "Exact T3 MCP tool name." },
        arguments: { type: "object", description: "Arguments object for that tool." },
      },
      required: ["name"],
      additionalProperties: false,
    }) as Record<string, unknown>,
  },
};

const ALL_TOOLKITS: ReadonlyArray<readonly [string, { readonly tools: Record<string, Tool.Any> }]> =
  [
    ["attachment", AttachmentToolkit],
    ["device", DeviceToolkit],
    ["environment", EnvironmentToolkit],
    ["feedback", FeedbackToolkit],
    ["html", HtmlToolkit],
    ["issues", IssuesToolkit],
    ["message", MessageToolkit],
    ["orchestrator", OrchestratorToolkit],
    ["preview", PreviewToolkit],
    ["previewControls", PreviewControlsToolkit],
    ["project", ProjectToolkit],
    ["pullRequests", PullRequestsToolkit],
    ["theme", ThemeToolkit],
    ["thread", ThreadToolkit],
    ["toolSearch", ToolSearchToolkit],
    ["workflow", WorkflowToolkit],
    ["worktree", WorktreeToolkit],
  ];

const TOOL_BY_NAME = new Map<string, Tool.Any>();
for (const [, kit] of ALL_TOOLKITS) {
  for (const tool of Object.values(kit.tools)) {
    TOOL_BY_NAME.set(tool.name, tool);
  }
}

const getTool = (name: string): Tool.Any => {
  const tool = TOOL_BY_NAME.get(name);
  if (!tool) throw new Error(`Unknown T3 MCP tool: ${name}`);
  return tool;
};

const validateToolArguments = (
  toolName: string,
  rawArgsText: string | undefined,
): { readonly ok: boolean; readonly parsed?: unknown; readonly error?: string } => {
  let parsed: unknown;
  try {
    parsed = rawArgsText && rawArgsText.trim().length > 0 ? JSON.parse(rawArgsText) : {};
  } catch (error) {
    return {
      ok: false,
      error: `Invalid JSON arguments: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!Predicate.isObject(parsed) || Array.isArray(parsed)) {
    return { ok: false, error: "Arguments must be a JSON object." };
  }
  const tool = TOOL_BY_NAME.get(toolName);
  if (!tool) {
    if (toolName === "tool_call") {
      const unknown = Object.keys(parsed).filter((key) => key !== "name" && key !== "arguments");
      if (unknown.length > 0) return { ok: false, error: `Unknown keys: ${unknown.join(", ")}` };
      if (typeof (parsed as Record<string, unknown>).name !== "string") {
        return { ok: false, error: "Missing string `name`" };
      }
      return { ok: true, parsed };
    }
    return { ok: false, error: `Unknown tool: ${toolName}` };
  }
  const schema = advertisedJsonSchema(tool) as { properties?: Record<string, unknown> };
  const accepted = new Set(
    Predicate.isObject(schema.properties) ? Object.keys(schema.properties) : [],
  );
  const unknownKeys = Object.keys(parsed).filter((key) => !accepted.has(key));
  if (unknownKeys.length > 0) {
    return { ok: false, error: `Unknown argument(s): ${unknownKeys.join(", ")}` };
  }
  try {
    const codec = Schema.toCodecJson(
      tool.parametersSchema as unknown as Schema.Codec<unknown, unknown>,
    );
    Schema.decodeUnknownSync(codec)(parsed);
    return { ok: true, parsed };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message.slice(0, 220) : String(error),
    };
  }
};

const callChatCompletions = async (
  creds: LeaselineCredentials,
  model: string,
  system: string,
  user: string,
  tools: ReadonlyArray<OpenAiToolDef>,
): Promise<{
  readonly status: number;
  readonly ok: boolean;
  readonly body?: ChatCompletionResponse;
  readonly errorText?: string;
  readonly latencyMs: number;
}> => {
  const started = Date.now();
  const response = await fetch(`${creds.baseURL}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${creds.apiKey}`,
    },
    body: JSON.stringify({
      model,
      temperature: 0,
      max_tokens: 512,
      messages: [
        { role: "system", content: system },
        { role: "user", content: user },
      ],
      tools,
      tool_choice: "auto",
    }),
  });
  const latencyMs = Date.now() - started;
  const text = await response.text();
  if (!response.ok) {
    return {
      status: response.status,
      ok: false,
      errorText: text.slice(0, 300),
      latencyMs,
    };
  }
  return {
    status: response.status,
    ok: true,
    body: JSON.parse(text) as ChatCompletionResponse,
    latencyMs,
  };
};

interface RoutingCase {
  readonly id: string;
  readonly tools: ReadonlyArray<OpenAiToolDef>;
  readonly prompt: string;
  readonly expectedTool: string | null;
  readonly checkArgs?: (args: Record<string, unknown>) => string | undefined;
}

const SIBLING_ORCHESTRATION_TOOLS: ReadonlyArray<OpenAiToolDef> = [
  toOpenAiTool(getTool("orchestrator_capabilities")),
  toOpenAiTool(getTool("delegate_task")),
  toOpenAiTool(getTool("task_status")),
  toOpenAiTool(getTool("t3_thread_launch")),
  toOpenAiTool(getTool("create_threads")),
];

const CORE_DEFERRED_PROXY_TOOLS: ReadonlyArray<OpenAiToolDef> = [
  toOpenAiTool(getTool("orchestrator_capabilities")),
  toOpenAiTool(getTool("delegate_task")),
  toOpenAiTool(getTool("task_status")),
  toOpenAiTool(getTool("tool_search")),
  toolCallOpenAiDef,
];

const WORKTREE_TOOLS: ReadonlyArray<OpenAiToolDef> = [
  toOpenAiTool(getTool("t3_worktree_status")),
  toOpenAiTool(getTool("t3_worktree_list")),
  toOpenAiTool(getTool("t3_worktree_handoff")),
];

const CONFIGURE_TOOLS: ReadonlyArray<OpenAiToolDef> = [
  toOpenAiTool(getTool("t3_thread_configure")),
  toOpenAiTool(getTool("t3_thread_launch")),
  toOpenAiTool(getTool("t3_project_list")),
  toOpenAiTool(getTool("orchestrator_capabilities")),
];

const ROUTING_CASES: ReadonlyArray<RoutingCase> = [
  {
    id: "positive_delegate_worktree",
    tools: SIBLING_ORCHESTRATION_TOOLS,
    prompt:
      "Delegate a background child agent in an isolated git worktree to review apps/server/src/mcp/advertisedJsonSchema.ts.",
    expectedTool: "delegate_task",
    checkArgs: (args) =>
      args.isolation === "worktree"
        ? undefined
        : `expected isolation="worktree", got ${String(args.isolation)}`,
  },
  {
    id: "counterfactual_thread_launch",
    tools: SIBLING_ORCHESTRATION_TOOLS,
    prompt:
      "Open a new top-level thread titled 'Dark Mode Polish' on a fresh git worktree branched from origin/main (startFromOrigin true) to implement dark mode polish.",
    expectedTool: "t3_thread_launch",
    checkArgs: (args) => {
      const ws = args.workspaceStrategy as Record<string, unknown> | undefined;
      return ws?.type === "worktree"
        ? undefined
        : `expected workspaceStrategy.type="worktree", got ${JSON.stringify(ws)}`;
    },
  },
  {
    id: "counterfactual_create_threads",
    tools: SIBLING_ORCHESTRATION_TOOLS,
    prompt:
      "Create two new top-level threads in this checkout (no new worktrees): one titled 'Fix Lint' to fix lint errors, and one titled 'Update Docs' to update the README.",
    expectedTool: "create_threads",
    checkArgs: (args) =>
      Array.isArray(args.threads) && args.threads.length === 2
        ? undefined
        : `expected 2 threads, got ${JSON.stringify(args.threads)}`,
  },
  {
    id: "deferred_tool_search",
    tools: CORE_DEFERRED_PROXY_TOOLS,
    prompt:
      "Check whether this thread is currently attached to a git worktree. You do not have the worktree tool yet, so find it first.",
    expectedTool: "tool_search",
  },
  {
    id: "no_arg_worktree_status",
    tools: WORKTREE_TOOLS,
    prompt: "Report this thread's current worktree status.",
    expectedTool: "t3_worktree_status",
    checkArgs: (args) =>
      Object.keys(args).length === 0
        ? undefined
        : `expected empty object {}, got keys [${Object.keys(args).join(", ")}]`,
  },
  {
    id: "model_selection_configure",
    tools: CONFIGURE_TOOLS,
    prompt:
      "Switch this current thread's model to provider instance `codex` and model `gpt-5.4` with option `reasoningEffort` set to `high`.",
    expectedTool: "t3_thread_configure",
    checkArgs: (args) => {
      const sel = args.modelSelection as Record<string, unknown> | undefined;
      return sel?.model === "gpt-5.4"
        ? undefined
        : `expected modelSelection.model="gpt-5.4", got ${JSON.stringify(sel)}`;
    },
  },
  {
    id: "abstain_ordinary_question",
    tools: SIBLING_ORCHESTRATION_TOOLS,
    prompt:
      "What HTTP status code means Not Found? Reply directly in one short sentence without calling any tools.",
    expectedTool: null,
  },
];

const SYSTEM_PROMPT =
  "You are a T3 Code assistant. Use the provided tools only when needed for the user's request. Follow each tool's description and parameter schema strictly.";

const main = async () => {
  if (process.env.RUN_LIVE_LEASELINE !== "1") {
    console.log(
      "Skipped live Leaseline schema check (set RUN_LIVE_LEASELINE=1 to execute against Leaseline).",
    );
    return;
  }

  const creds = loadLeaselineCredentials();
  const models = (process.env.LEASELINE_MODELS ?? DEFAULT_MODELS.join(","))
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);

  // Batch all 100 T3 MCP tools into two ~50-tool catalogs to stay under common per-request limits while testing every schema.
  const allOpenAiTools: ReadonlyArray<OpenAiToolDef> = [
    ...Array.from(TOOL_BY_NAME.values(), toOpenAiTool),
    toolCallOpenAiDef,
  ];
  const half = Math.ceil(allOpenAiTools.length / 2);
  const catalogBatches: ReadonlyArray<readonly [string, ReadonlyArray<OpenAiToolDef>]> = [
    ["catalog_batch_1", allOpenAiTools.slice(0, half)],
    ["catalog_batch_2", allOpenAiTools.slice(half)],
  ];

  let anySchemaRejection = false;
  const summaryRows: Array<{
    readonly model: string;
    readonly batch1Status: number;
    readonly batch2Status: number;
    readonly routedCorrect: number;
    readonly routedTotal: number;
    readonly decodedValid: number;
    readonly decodedTotal: number;
    readonly details: ReadonlyArray<string>;
  }> = [];

  for (const model of models) {
    console.log(`\n=== Model: ${model} ===`);
    const batchStatuses: Record<string, number> = {};
    for (const [batchName, batchTools] of catalogBatches) {
      const res = await callChatCompletions(
        creds,
        model,
        SYSTEM_PROMPT,
        "Reply with OK only. Do not call any tool.",
        batchTools,
      );
      batchStatuses[batchName] = res.status;
      if (!res.ok) {
        anySchemaRejection = true;
        console.log(
          `  [FAIL] ${batchName} (${batchTools.length} tools): HTTP ${res.status} - ${res.errorText}`,
        );
      } else {
        console.log(
          `  [PASS] ${batchName} (${batchTools.length} tools): HTTP ${res.status} (${res.latencyMs}ms)`,
        );
      }
    }

    let routedCorrect = 0;
    let decodedValid = 0;
    let decodedTotal = 0;
    const details: Array<string> = [];

    for (const testCase of ROUTING_CASES) {
      const res = await callChatCompletions(
        creds,
        model,
        SYSTEM_PROMPT,
        testCase.prompt,
        testCase.tools,
      );
      if (!res.ok) {
        anySchemaRejection = true;
        const msg = `${testCase.id}: HTTP ${res.status} (${res.errorText})`;
        details.push(`FAIL ${msg}`);
        console.log(`  [FAIL] ${msg}`);
        continue;
      }
      const calls = res.body?.choices?.[0]?.message?.tool_calls ?? [];
      const firstCall = calls[0];
      const calledName = firstCall?.function?.name ?? null;

      if (testCase.expectedTool === null) {
        const ok = calledName === null;
        if (ok) routedCorrect++;
        const tag = ok ? "PASS" : "FAIL";
        const msg = `${testCase.id}: expected=none got=${calledName ?? "none"} (${res.latencyMs}ms)`;
        details.push(`${tag} ${msg}`);
        console.log(`  [${tag}] ${msg}`);
        continue;
      }

      const routeOk = calledName === testCase.expectedTool;
      let decodeOk = false;
      let argCheckError: string | undefined;
      if (calledName !== null) {
        decodedTotal++;
        const validation = validateToolArguments(calledName, firstCall?.function?.arguments);
        decodeOk = validation.ok;
        if (decodeOk) {
          decodedValid++;
          if (routeOk && testCase.checkArgs && Predicate.isObject(validation.parsed)) {
            argCheckError = testCase.checkArgs(validation.parsed as Record<string, unknown>);
          }
        } else {
          argCheckError = validation.error;
        }
      }

      const caseOk = routeOk && decodeOk && argCheckError === undefined;
      if (caseOk) routedCorrect++;
      const tag = caseOk ? "PASS" : "WARN";
      const msg = `${testCase.id}: expected=${testCase.expectedTool} got=${calledName ?? "none"} decode=${decodeOk}${argCheckError ? ` note=${argCheckError}` : ""} (${res.latencyMs}ms)`;
      details.push(`${tag} ${msg}`);
      console.log(`  [${tag}] ${msg}`);
    }

    summaryRows.push({
      model,
      batch1Status: batchStatuses.catalog_batch_1 ?? 0,
      batch2Status: batchStatuses.catalog_batch_2 ?? 0,
      routedCorrect,
      routedTotal: ROUTING_CASES.length,
      decodedValid,
      decodedTotal,
      details,
    });
  }

  console.log("\n=== Live Leaseline Summary ===");
  console.log("| Model | Batch 1 (50 tools) | Batch 2 (50 tools) | Routing+Args | Schema Decode |");
  console.log("| --- | --- | --- | --- | --- |");
  for (const row of summaryRows) {
    console.log(
      `| ${row.model} | HTTP ${row.batch1Status} | HTTP ${row.batch2Status} | ${row.routedCorrect}/${row.routedTotal} | ${row.decodedValid}/${row.decodedTotal} |`,
    );
  }

  if (anySchemaRejection) {
    process.exitCode = 1;
  }
};

await main();

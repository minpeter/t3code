import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { McpProviderSessions } from "@t3tools/provider-core/server/McpProviderSessions";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, McpServer } from "effect/ai";

import { AssetSigner } from "../assets/AssetSigner.ts";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { DeviceService } from "../device/DeviceService.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { EnvironmentThemeService } from "../environmentTheme.ts";
import { FeedbackStore } from "../feedback/FeedbackStore.ts";
import { GitManager } from "../git/GitManager.ts";
import { GitWorkflowService } from "../git/GitWorkflowService.ts";
import { IssueService } from "../issue/IssueService.ts";
import { McpSignIn } from "../mcpApps/McpSignIn.ts";
import { OrchestratorV2 } from "../orchestration-v2/Orchestrator.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadImportService } from "../orchestration-v2/ThreadImportService.ts";
import { ThreadIssueService } from "../orchestration-v2/ThreadIssueService.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ThreadSearch } from "../orchestration-v2/ThreadSearch.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as HandoffTestkit from "../peer/handoff/ThreadHandoff.testkit.ts";
import { PeerForwarding } from "../peer/PeerForwarding.ts";
import { PeerLinkRequests } from "../peer/PeerLinkRequests.ts";
import { PeerLinks } from "../peer/PeerLinks.ts";
import { RemoteDelegation } from "../peer/RemoteDelegation.ts";
import { PreviewManager } from "../preview/Manager.ts";
import { PreviewBrowser } from "../preview/PreviewBrowser.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import { ProjectService } from "../project/ProjectService.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { DocumentText } from "../provider/DocumentText.ts";
import { ProviderRegistry } from "../provider/ProviderRegistry.ts";
import { PullRequestReviewGuideService } from "../pullRequest/PullRequestReviewGuideService.ts";
import { PullRequestService } from "../pullRequest/PullRequestService.ts";
import { HostResources } from "../resourceTelemetry/HostResources.ts";
import { ScheduledTaskService } from "../scheduledTasks/ScheduledTaskService.ts";
import { SecretRequests } from "../secrets/SecretRequests.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { SourceControlRepositoryService } from "../sourceControl/SourceControlRepositoryService.ts";
import { AnalyticsService } from "../telemetry/AnalyticsService.ts";
import { GitVcsDriver } from "../vcs/GitVcsDriver.ts";
import { VcsStatusBroadcaster } from "../vcs/VcsStatusBroadcaster.ts";
import { Workflows } from "../workflows/Workflows.ts";
import { TaskFolders } from "../workspace/TaskFolders.ts";
import { WorkspaceFolders } from "../workspace/WorkspaceFolders.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolExposure from "./McpToolExposure.ts";
import { PreviewAutomationBroker } from "./PreviewAutomationBroker.ts";

const TOOL_NAME_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/;
// Codex compacts tool inputSchemas exceeding 5,000 bytes; keep every T3 tool strictly below it.
const CODEX_COMPACTION_THRESHOLD_BYTES = 5_000;
const CONTROL_OR_BIDI_PATTERN =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u202A-\u202E\u2066-\u2069]/u;

const utf8Bytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value) ?? "", "utf8");

const toolHandlerServices = Layer.mergeAll(
  Layer.mock(AnalyticsService)({}),
  Layer.mock(AssetSigner)({}),
  Layer.mock(DeviceService)({}),
  Layer.mock(DocumentText)({}),
  Layer.mock(EnvironmentThemeService)({}),
  Layer.mock(FeedbackStore)({}),
  Layer.mock(GitManager)({}),
  Layer.mock(GitVcsDriver)({}),
  Layer.mock(GitWorkflowService)({}),
  Layer.mock(HostResources)({}),
  Layer.mock(IssueService)({}),
  Layer.mock(ManagedProjectFolders)({ namedProjectsRoot: "" }),
  Layer.mock(McpProviderSessions)({}),
  Layer.mock(McpSignIn)({}),
  Layer.mock(OrchestratorV2)({}),
  Layer.mock(PeerForwarding)({}),
  Layer.mock(PeerLinkRequests)({}),
  Layer.mock(PeerLinks)({}),
  Layer.mock(PreviewAutomationBroker)({}),
  Layer.mock(PreviewBrowser)({}),
  Layer.mock(PreviewManager)({}),
  Layer.mock(ProjectCloneTracker)({}),
  Layer.mock(ProjectService)({}),
  Layer.mock(ProjectSetupScriptRunner)({}),
  Layer.mock(ProviderAdapterRegistryV2)({}),
  Layer.mock(ProviderRegistry)({}),
  Layer.mock(PullRequestReviewGuideService)({}),
  Layer.mock(PullRequestService)({}),
  Layer.mock(RemoteDelegation)({}),
  Layer.mock(ScheduledTaskService)({}),
  Layer.mock(SecretRequests)({}),
  Layer.mock(ServerEnvironment)({}),
  Layer.mock(ServerSecretStore)({}),
  Layer.mock(ServerSettingsService)({}),
  Layer.mock(SourceControlRepositoryService)({}),
  Layer.mock(TaskFolders)({}),
  Layer.mock(ThreadImportService)({}),
  Layer.mock(ThreadIssueService)({}),
  Layer.mock(ThreadLaunchService)({}),
  Layer.mock(ThreadManagementService)({}),
  Layer.mock(ThreadSearch)({}),
  Layer.mock(VcsStatusBroadcaster)({}),
  Layer.mock(Workflows)({}),
  Layer.mock(WorkspaceFolders)({}),
  ThreadViewers.layer,
  HandoffTestkit.layerUnused,
  NodeSqliteClient.layer({ filename: ":memory:" }),
  ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-conformance-" }),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

const makeCatalogLayer = () =>
  Layer.mergeAll(McpHttpServer.layerTools, McpHttpServer.layerToolSearch).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provide(toolHandlerServices),
  );

const isAgentVisible = (annotations: Context.Context<never>): boolean => {
  const enabledWhen = Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
  return (
    enabledWhen !== McpInvocationContext.hiddenFromThreads &&
    enabledWhen !== McpInvocationContext.linkedCallersOnly
  );
};

const ROOT_CANONICAL_ORDER = ["type", "properties", "required", "additionalProperties"];

const checkSchemaNode = (
  node: unknown,
  path: string,
  allowUntypedJson: boolean,
  violations: Array<string>,
  isRoot = false,
): void => {
  if (typeof node === "boolean") {
    violations.push(`bare boolean schema at ${path}`);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((item, index) =>
      checkSchemaNode(item, `${path}[${index}]`, allowUntypedJson, violations),
    );
    return;
  }
  if (typeof node !== "object" || node === null) return;

  const record = node as Record<string, unknown>;
  const keys = Object.keys(record);
  if (isRoot) {
    // McpSchema.Tool serializes root inputSchema keys in fixed struct order.
    const expectedRootKeys = [
      ...ROOT_CANONICAL_ORDER.filter((key) => key in record),
      ...keys.filter((key) => !ROOT_CANONICAL_ORDER.includes(key)).sort(),
    ];
    if (JSON.stringify(keys) !== JSON.stringify(expectedRootKeys)) {
      violations.push(`non-canonical root key order at ${path}: [${keys.join(", ")}]`);
    }
  } else {
    const sortedKeys = [...keys].sort();
    if (JSON.stringify(keys) !== JSON.stringify(sortedKeys)) {
      violations.push(`non-canonical key order at ${path}: [${keys.join(", ")}]`);
    }
  }

  if (keys.length === 0 && !allowUntypedJson) {
    violations.push(`empty untyped schema {} at ${path}`);
  }
  if ("$ref" in record) violations.push(`unresolved $ref at ${path}`);
  if ("$defs" in record || "definitions" in record) violations.push(`$defs/definitions at ${path}`);
  if ("oneOf" in record) violations.push(`oneOf at ${path}`);
  if ("allOf" in record) violations.push(`allOf at ${path}`);
  if ("not" in record) violations.push(`not at ${path}`);
  if ("patternProperties" in record) violations.push(`patternProperties at ${path}`);
  if (record.additionalProperties === true) violations.push(`additionalProperties:true at ${path}`);

  if (record.type === "array") {
    if (!("items" in record)) {
      violations.push(`array missing items at ${path}`);
    } else if (Array.isArray(record.items)) {
      violations.push(`tuple array items at ${path}`);
    } else if (typeof record.items === "boolean") {
      violations.push(`boolean array items at ${path}`);
    }
  }

  if (Array.isArray(record.enum) && record.enum.some((value) => typeof value !== "string")) {
    violations.push(`non-string enum value at ${path}`);
  }

  if (Array.isArray(record.required)) {
    const props =
      typeof record.properties === "object" && record.properties !== null
        ? (record.properties as Record<string, unknown>)
        : {};
    const seen = new Set<string>();
    for (const entry of record.required) {
      if (typeof entry !== "string") {
        violations.push(`non-string required entry at ${path}`);
        continue;
      }
      if (!(entry in props))
        violations.push(`required key "${entry}" missing from properties at ${path}`);
      if (seen.has(entry)) violations.push(`duplicate required key "${entry}" at ${path}`);
      seen.add(entry);
    }
  }

  for (const [key, value] of Object.entries(record)) {
    if (key === "additionalProperties" && typeof value === "boolean") continue;
    if (key === "properties" && typeof value === "object" && value !== null) {
      for (const [propName, propSchema] of Object.entries(value as Record<string, unknown>)) {
        checkSchemaNode(propSchema, `${path}.properties.${propName}`, allowUntypedJson, violations);
      }
    } else if (key === "items" || key === "additionalProperties" || key === "anyOf") {
      checkSchemaNode(value, `${path}.${key}`, allowUntypedJson, violations);
    }
  }
};

it.effect(
  "every registered MCP tool conforms to schema hygiene, naming, and host compaction budgets",
  () =>
    Effect.gen(function* () {
      const mcp = yield* McpServer.McpServer;
      expect(mcp.tools.length).toBeGreaterThanOrEqual(90);

      const seenNames = new Set<string>();
      const violations: Array<string> = [];

      for (const { tool, annotations } of mcp.tools) {
        if (!TOOL_NAME_PATTERN.test(tool.name)) {
          violations.push(`${tool.name}: invalid tool name`);
        }
        if (seenNames.has(tool.name)) {
          violations.push(`${tool.name}: duplicate tool name`);
        }
        seenNames.add(tool.name);

        const description = tool.description ?? "";
        if (description.trim().length === 0) {
          violations.push(`${tool.name}: empty description`);
        }
        if (CONTROL_OR_BIDI_PATTERN.test(description)) {
          violations.push(`${tool.name}: control or bidi character in description`);
        }

        const schema = tool.inputSchema as Record<string, unknown>;
        if (schema.type !== "object") {
          violations.push(`${tool.name}: root type must be "object", got ${String(schema.type)}`);
        }
        for (const forbidden of ["anyOf", "oneOf", "allOf", "not"]) {
          if (forbidden in schema) {
            violations.push(`${tool.name}: root schema must not use ${forbidden}`);
          }
        }

        const props =
          typeof schema.properties === "object" && schema.properties !== null
            ? Object.keys(schema.properties as Record<string, unknown>)
            : [];
        if (props.length === 0 && schema.additionalProperties !== false) {
          violations.push(`${tool.name}: no-arg tool must set additionalProperties: false`);
        }

        const schemaBytes = utf8Bytes(schema);
        if (schemaBytes > CODEX_COMPACTION_THRESHOLD_BYTES) {
          violations.push(
            `${tool.name}: inputSchema is ${schemaBytes} bytes (exceeds ${CODEX_COMPACTION_THRESHOLD_BYTES}-byte compaction limit)`,
          );
        }

        // Outside-only `t3_workflow` intentionally accepts arbitrary JSON in `input` / `value`.
        const allowUntypedJson = !isAgentVisible(annotations) && tool.name === "t3_workflow";
        checkSchemaNode(schema, tool.name, allowUntypedJson, violations, true);
      }

      const toolCall = mcp.tools.find(({ tool }) => tool.name === McpToolExposure.TOOL_CALL)?.tool;
      expect(toolCall?.inputSchema).toEqual({
        additionalProperties: false,
        properties: {
          arguments: { description: "Arguments object for that tool.", type: "object" },
          name: { description: "Exact T3 MCP tool name.", type: "string" },
        },
        required: ["name"],
        type: "object",
      });

      expect(violations).toEqual([]);
    }).pipe(Effect.provide(makeCatalogLayer())),
);

it.effect(
  "produces byte-identical tools/list catalog serialization across independent builds",
  () =>
    Effect.gen(function* () {
      const serializeCatalog = Effect.gen(function* () {
        const mcp = yield* McpServer.McpServer;
        return JSON.stringify(
          mcp.tools.map(({ tool }) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: tool.inputSchema,
          })),
        );
      });

      const first = yield* serializeCatalog.pipe(Effect.provide(makeCatalogLayer()));
      const second = yield* serializeCatalog.pipe(Effect.provide(makeCatalogLayer()));
      expect(first).toBe(second);
    }),
);

it.effect("McpToolExposure.search breaks score ties deterministically by tool name", () =>
  Effect.gen(function* () {
    const exposure = McpToolExposure.make(
      () => [
        {
          name: "z_alpha_tool",
          description: "Checks alpha state.",
          inputSchema: { type: "object" },
        },
        {
          name: "a_alpha_tool",
          description: "Checks alpha state.",
          inputSchema: { type: "object" },
        },
        {
          name: "m_alpha_tool",
          description: "Checks alpha state.",
          inputSchema: { type: "object" },
        },
      ],
      () => Effect.void,
    );

    const results = yield* exposure.search("session-1", "alpha", { mode: "deferred-proxy" });
    expect(results.map((entry) => entry.name)).toEqual([
      "a_alpha_tool",
      "m_alpha_tool",
      "z_alpha_tool",
    ]);
  }),
);

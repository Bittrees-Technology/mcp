import {configuredWorkAssignments} from './work-assignments.mjs';
import {configuredCrmAssignments} from './crm-assignment-runtime.mjs';
import {WorkflowDevices} from './workflow-devices.mjs';
import {configuredCredentials} from './credential-config.mjs';
import {TaskSync} from "./task-sync.mjs";
import {PrivateReads} from './private-reads.mjs';
import {RolesConsumer} from "./roles-consumer.mjs";
import {rolesObserver} from "./status.mjs";
import { SourceConnections } from "./source-connections.mjs";
import { AiWorker } from "./ai-worker.mjs";
import { CATALOG } from "../ecosystem/catalog.mjs";
import { AiClient } from "./ai-client.mjs";
import { AiSecrets } from "./ai-secrets.mjs";
import { AiConnections } from "./ai-connections.mjs";
import { createMcpHandler } from "./http.mjs";
import { Engine } from "./engine.mjs";
import { FileStore, PostgresStore } from "./store.mjs";
export async function runtime(env = process.env) {
  const aiConfigured = env.MCP_AI_CLIENT_CREDENTIAL !== undefined || env.MCP_AI_ENCRYPTION_KEY !== undefined;

  let store;
  if (env.MCP_DATABASE_URL) {
    const { Pool } = await import("pg");
    const pool = new Pool({
      connectionString: env.MCP_DATABASE_URL,
      max: 3,
      connectionTimeoutMillis: 5000,
      statement_timeout: 10000,
    });
    store = new PostgresStore(pool, { allowLegacy: !aiConfigured });
    // Transactions validate readiness; public pages and diagnostics must survive a cold database outage.
  } else if (env.NODE_ENV !== "production" && env.MCP_LOCAL_STATE) {
    store = new FileStore(env.MCP_LOCAL_STATE);
  } else
    store = {
      transaction: async () => {
        throw Object.assign(new Error("Dedicated database not configured"), {
          statusCode: 503,
        });
      },
    };
  const credentials = configuredCredentials(env);
  const rolesConsumer=new RolesConsumer({gatewayKey:env.MCP_AUTHORITY_REQUEST_PRIVATE_KEY,decisionKey:env.MCP_ROLES_DECISION_PUBLIC_KEY,
    bindings:JSON.parse(env.MCP_ROLES_BINDINGS_JSON || '[]')});
  let aiConnections, aiWorker;
  if (aiConfigured) {
    const secrets = new AiSecrets(env.MCP_AI_ENCRYPTION_KEY);
    const client = new AiClient({
      clientCredential: env.MCP_AI_CLIENT_CREDENTIAL,
      resolveCredential: (intent) => {
        const credential = credentials.find((entry) => entry.tenant === intent.tenant && entry.subject === intent.subject);
        return aiConnections.credentialForDispatch(credential, intent);
      },
    });
    aiConnections = new AiConnections(store, { client, secrets });
    aiWorker = new AiWorker(store, { transport: client, catalog: CATALOG, rolesConsumer,
      resolveActor: (tenant, subject) => credentials.find((entry) => entry.tenant === tenant && entry.subject === subject),
    });
  }
  return createMcpHandler({
    aiConnections,
    workAssignments:configuredWorkAssignments({env,rolesConsumer}),
    crmAssignments:configuredCrmAssignments({env,rolesConsumer}),
    workflowDevices:new WorkflowDevices({rolesConsumer,connections:JSON.parse(env.MCP_WORKFLOW_DEVICES_JSON || "[]")}),
    taskSync:new TaskSync(store,{rolesConsumer,connections:JSON.parse(env.MCP_TASK_SYNC_CONNECTIONS_JSON || "[]")}),
    rolesReadiness:rolesConsumer.readiness(),
    sourceConnections: new SourceConnections([...JSON.parse(env.MCP_SOURCE_CONNECTIONS_JSON || "[]"), ...JSON.parse(env.MCP_QUALIFIED_CONNECTIONS_JSON || "[]")], fetch, rolesConsumer),
    privateReads:new PrivateReads({enabled:env.MCP_PRIVATE_READS_ENABLED==='true',deviceEnabled:env.MCP_PRIVATE_DEVICE_READS_ENABLED==='true',store,connections:JSON.parse(env.MCP_PRIVATE_READ_CONNECTIONS_JSON||'[]'),rolesConsumer}),
    engine: new Engine(store, { aiWorker }),
    credentials,
    workerToken: env.MCP_WORKER_TOKEN,
    cronToken: env.CRON_SECRET,
    observeRoles: rolesObserver(),
    release:
      env.VERCEL_GIT_COMMIT_SHA ?? env.MCP_RELEASE_COMMIT ?? "development",
  });
}

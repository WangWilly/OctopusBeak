import { CaptchaProviderRejectedError } from "../captcha-rejection.ts";
import assert from "node:assert/strict";
import { productRunResult } from "../workflow-run-result.ts";
import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomUUID } from "node:crypto";
import { MessageChannel, Worker, type MessagePort } from "node:worker_threads";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import test from "node:test";
import { FailureCodeError } from "../workflow-failures.ts";
import type { WorkflowBrowserPort, WorkflowDefinition, WorkflowFinancialCommitPort } from "../workflow-executor.ts";
import type { PGliteWorkflowRunItem, PGliteWorkflowRunResult } from "../../../ledger/pglite/workflow-run.ts";
import {
  APP_WORKFLOW_WORKER_PROTOCOL_VERSION,
  parseAppWorkflowWorkerInboundFrame,
  parseAppWorkflowBrowserConnection,
  parseAppWorkflowPgliteRpc,
  parseAppWorkflowWorkerOutboundFrame,
  parseAppWorkflowWorkerStart,
  type AppWorkflowWorkerOutboundFrame,
} from "./app-workflow-worker-protocol.ts";
import {
  HOST_CALL_CONTRACTS,
  type HostCallMethod,
  type HostCallRequest,
} from "./app-workflow-host-calls.ts";
import {
  childRpcCapabilities,
  fixedCapabilities,
  runAppWorkflowWorker,
  runAppWorkflowWorkerThread,
} from "./app-workflow-worker-runtime.ts";
import { chromiumThreadHost, createChromiumThreadHost } from "./execution-host.ts";
import { inputForCheck } from "./task-run-check-support.ts";
import { ATTACHED_PREVIEW_PRODUCTS } from "../../preview-sources/attached-products.ts";
import type { WorkflowPreviewWritePort } from "../../preview-sources/workflow.ts";
import { createPGliteChildRpcServer } from "../../../../electron/pglite-child-rpc.ts";

/** A registered browser workflow, since the worker protocol refuses an unknown id; the check supplies its definition. */
const FIXTURE_WORKFLOW_ID = "ctbc-statements";

const start = {
  protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION,
  workflowId: FIXTURE_WORKFLOW_ID,
  taskRunId: "run-fixture-1",
  input: { credential: "sensitive-fixture" },
} as const;

/** A well-formed child RPC descriptor whose socket a check never expects to answer. */
const pgliteRpc = { endpoint: "/tmp/octopusbeak-fixture.sock", token: "a".repeat(32) } as const;

const contract = {
  stageId: "fixture-verification",
  title: "Complete the fixture verification",
  targets: [{ id: "answer", label: "Answer", semanticId: "verification-answer", modes: ["type"] as const }],
  contextRegions: [],
  completion: { mode: "inline" as const, targetIds: ["answer"] },
  focus: { targetId: "answer", contextRegionIds: [] },
};

type CallFrame = Extract<AppWorkflowWorkerOutboundFrame, { kind: "call" }>;

function call(method: string, request: unknown) {
  return { protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION, kind: "call", callId: randomUUID(), method, request } as const;
}

function reply(callId: string, result: unknown = null) {
  return { protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION, kind: "reply", callId, ok: true, result } as const;
}

/** Validates a host call the way the host does: the envelope, then its method's request contract. */
function parseCall<M extends HostCallMethod>(method: M, request: unknown): HostCallRequest<M> {
  const frame = parseAppWorkflowWorkerOutboundFrame(call(method, request));
  assert.equal(frame.kind, "call");
  return HOST_CALL_CONTRACTS[method].parseRequest((frame as CallFrame).request);
}

function isCall<M extends HostCallMethod>(
  frame: AppWorkflowWorkerOutboundFrame,
  method: M,
): frame is CallFrame & Readonly<{ method: M; request: HostCallRequest<M> }> {
  return frame.kind === "call" && frame.method === method;
}

/** An event or commit attempt, which a healthy host acknowledges once it is persisted. */
function isAcknowledgedCall(frame: AppWorkflowWorkerOutboundFrame): frame is CallFrame {
  return isCall(frame, "event") || isCall(frame, "commitAttempt");
}

function eventCodes(frames: readonly AppWorkflowWorkerOutboundFrame[]) {
  return frames.flatMap((frame) => isCall(frame, "event") ? [frame.request.event.code] : []);
}

test("worker protocol preserves the ddddocr OCR strategy and rejects Tesseract settings", () => {
  const request = { contract: { ...contract, challengeKind: "text-captcha", ocrAttemptPlan: [{ recognizer: "ddddocr" }] } };
  const parsed = parseCall("humanAssistance", request);
  assert.deepEqual(parsed.contract.ocrAttemptPlan, request.contract.ocrAttemptPlan);
  for (const strategy of [
    { imagePreprocessing: ["rakuten-teal-foreground"], ocrCharacterSegmentation: "rakuten-four-slots" },
    { recognizer: "ddddocr", imagePreprocessing: [] },
    { recognizer: "ddddocr", ddddocrModel: "common" },
  ]) {
    assert.throws(() => parseCall("humanAssistance", {
      contract: { ...request.contract, ocrAttemptPlan: [strategy] },
    }), /protocol rejected/);
  }
  for (const setting of [{ imagePreprocessing: ["remove-interference-lines"] }, { ocrPageSegmentationMode: "single-line" }]) {
    assert.throws(() => parseCall("humanAssistance", {
      contract: { ...request.contract, ...setting },
    }), /protocol rejected/);
  }
});

function runItem(): PGliteWorkflowRunItem {
  return {
    provider: "fixture",
    product: "fixture",
    itemKey: "fixture-item",
    command: { kind: "financial.source.admit", request: {} },
  } as unknown as PGliteWorkflowRunItem;
}

function successfulCommit(items: readonly PGliteWorkflowRunItem[] = [runItem()]): PGliteWorkflowRunResult<unknown> {
  return {
    status: "completed",
    items: items.map((item) => ({
      itemKey: item.itemKey, provider: item.provider, product: item.product,
      status: "committed", admissionSummaries: [], value: null, relationWarnings: [],
    })),
    diagnostics: [],
    committedCount: items.length,
    failedCount: 0,
  };
}

test("worker protocol rejects malformed, oversized, and unexpected frames", () => {
  assert.equal(parseAppWorkflowWorkerStart(start).taskRunId, "run-fixture-1");
  assert.throws(
    () => parseAppWorkflowWorkerStart({ ...start, workflowId: "unregistered-workflow" }),
    "a start frame for a workflow the App does not register is refused",
  );
  assert.throws(
    () => parseAppWorkflowWorkerStart({ ...start, unexpected: "raw provider response" }),
    /protocol rejected/u,
  );
  const assistance = HOST_CALL_CONTRACTS.humanAssistance;
  assert.equal(assistance.kind, "request");
  const assistanceReply = parseAppWorkflowWorkerInboundFrame(reply(randomUUID(), { status: "pending" }));
  assert.throws(
    () => assistance.kind === "request"
      && assistance.parseResult(assistanceReply.kind === "reply" && assistanceReply.ok ? assistanceReply.result : null, { contract }),
    /protocol rejected/u,
    "a pending assistance status is not an answer",
  );
  assert.throws(
    () => parseAppWorkflowWorkerInboundFrame({ ...reply(randomUUID()), callId: "x" }),
    /protocol rejected/u,
    "a reply is correlated by a UUID",
  );
  assert.throws(
    () => parseAppWorkflowWorkerOutboundFrame({ ...call("event", {}), callId: "e1" }),
    /protocol rejected/u,
    "a call is correlated by a UUID",
  );
  assert.throws(
    () => parseAppWorkflowWorkerOutboundFrame({ ...call("event", {}), protocolVersion: 2 }),
    /protocol rejected/u,
  );
  assert.throws(
    () => parseCall("event", { event: { runId: "run-fixture-1", stage: "collection", outcome: "advanced", code: "valid-code", occurredAt: "2026-09-26T00:00:00.000Z", raw: "source bytes" } }),
    /protocol rejected/u,
  );
  const scopedProgressEvent = parseCall("event", {
    event: {
      runId: "run-fixture-1",
      stage: "collection",
      outcome: "started", code: "statement-download-started",
      occurredAt: "2026-10-04T00:00:00.000Z",
      statementType: "deposit",
      activity: "download",
      retrying: true,
    },
  });
  assert.equal(scopedProgressEvent.event.statementType, "deposit");
  assert.equal(scopedProgressEvent.event.activity, "download");
  assert.equal(scopedProgressEvent.event.retrying, true);
  for (const metadata of [
    { activity: { value: "download" } },
    { activity: "delete" },
    { statementType: "private-account-name" },
    { statementType: 42 },
    { retrying: "true" },
  ]) {
    assert.throws(() => parseCall("event", {
      event: {
        runId: "run-fixture-1",
        stage: "collection",
        outcome: "started", code: "statement-download-started",
        occurredAt: "2026-10-04T00:00:00.000Z",
        ...metadata,
      },
    }), /protocol rejected/u, "only bounded progress metadata crosses the worker boundary");
  }
  assert.throws(
    () => parseAppWorkflowWorkerStart({ ...start, input: { credential: "x".repeat(2_000_000) } }),
    /protocol rejected/u,
  );
  assert.equal(parseAppWorkflowWorkerStart({
    ...start,
    workflowId: "exchange-rates",
    input: null,
  }).workflowId, "exchange-rates");
  assert.throws(() => parseAppWorkflowWorkerStart({
    ...start,
    browserConnection: { endpoint: "http://127.0.0.1:9222", targetId: "fixture-target" },
  }), /protocol rejected/u, "the core start never carries a DevTools descriptor");
  assert.equal(parseAppWorkflowWorkerStart({ ...start, workflowId: "sync-maicoin", input: null }).workflowId, "sync-maicoin");
  for (const rpc of [pgliteRpc, undefined]) {
    assert.throws(
      () => parseAppWorkflowWorkerStart({ ...start, pgliteRpc: rpc }),
      /protocol rejected/u,
      "the core start never carries a PGlite descriptor",
    );
  }
});

test("a PGlite child RPC descriptor is an endpoint and a bounded token", () => {
  assert.deepEqual(parseAppWorkflowPgliteRpc(pgliteRpc), pgliteRpc);
  for (const invalid of [
    { ...pgliteRpc, token: "short" },
    { ...pgliteRpc, token: `${"a".repeat(32)}/` },
    { ...pgliteRpc, endpoint: "" },
    { ...pgliteRpc, endpoint: "x".repeat(1_025) },
    { ...pgliteRpc, extra: true },
    { endpoint: pgliteRpc.endpoint },
    null,
  ]) {
    assert.throws(() => parseAppWorkflowPgliteRpc(invalid), /protocol rejected/u, JSON.stringify(invalid));
  }
});

test("a DevTools descriptor is a bare loopback page", () => {
  const connection = { endpoint: "http://127.0.0.1:9222", targetId: "fixture-target" };
  assert.deepEqual(parseAppWorkflowBrowserConnection(connection), connection);
  for (const invalid of [
    { ...connection, endpoint: "https://127.0.0.1:9222" },
    { ...connection, endpoint: "http://localhost:9222" },
    { ...connection, endpoint: "http://127.0.0.1" },
    { ...connection, endpoint: "http://127.0.0.1:9222/json" },
    { ...connection, endpoint: "http://127.0.0.1:9222/?q=1" },
    { ...connection, endpoint: "http://127.0.0.1:9222/#page" },
    { ...connection, targetId: "page/../other" },
    { ...connection, extra: true },
  ]) {
    assert.throws(() => parseAppWorkflowBrowserConnection(invalid), /protocol rejected/u, JSON.stringify(invalid));
  }
});

async function startRefusal(run: (port: MessagePort) => Promise<void>) {
  const channel = new MessageChannel();
  const frames: unknown[] = [];
  channel.port2.on("message", (value: unknown) => frames.push(value));
  try {
    await run(channel.port1);
    await new Promise((resolve) => setImmediate(resolve));
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
  return frames;
}

const REFUSED_START = [{ protocolVersion: 3, kind: "failed", taskRunId: null, errorCode: "protocol-invalid" }];
const exchangeRateStart = { ...start, workflowId: "exchange-rates", input: null };
const hostPage: WorkflowBrowserPort = { async withPage() { throw new Error("unused"); } };

test("a browser workflow starts only with a browser and a nonbrowser workflow only without one", async () => {
  assert.deepEqual(await startRefusal((port) => runAppWorkflowWorker(start, { port, capabilities: fixedCapabilities({}) })), REFUSED_START);
  assert.deepEqual(
    await startRefusal((port) => runAppWorkflowWorker(exchangeRateStart, { port, browser: hostPage, capabilities: fixedCapabilities({}) })),
    REFUSED_START,
  );
});

test("the worker core refuses a start that carries a PGlite descriptor", async () => {
  assert.deepEqual(
    await startRefusal((port) => runAppWorkflowWorker({ ...start, pgliteRpc }, {
      port, browser: hostPage, capabilities: fixedCapabilities({}),
    })),
    REFUSED_START,
  );
  assert.deepEqual(
    await startRefusal((port) => runAppWorkflowWorker({ ...exchangeRateStart, pgliteRpc }, {
      port, capabilities: fixedCapabilities({}),
    })),
    REFUSED_START,
  );
});

/** A local socket that accepts child RPC connections and never answers their authentication. */
async function silentPgliteEndpoint() {
  const endpoint = join(tmpdir(), `ob-silent-${randomUUID().slice(0, 12)}.sock`);
  const sockets: Socket[] = [];
  let connected!: () => void;
  const firstConnection = new Promise<void>((resolve) => { connected = resolve; });
  const server = createServer((socket) => {
    sockets.push(socket);
    connected();
  });
  await new Promise<void>((resolve) => server.listen(endpoint, resolve));
  return {
    descriptor: { endpoint, token: "a".repeat(32) },
    sockets,
    firstConnection,
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const unusedTdccSession = {
  async open() { throw new Error("unused"); },
  async signInDetails() { throw new Error("unused"); },
  saveSession() { throw new Error("unused"); },
} as const;

test("the child RPC source dials only for a definition that declares a capability, and hangs up when cancelled", { timeout: 10_000 }, async () => {
  const silent = await silentPgliteEndpoint();
  const request = (definition: WorkflowDefinition, signal: AbortSignal) => ({
    definition, workflowId: FIXTURE_WORKFLOW_ID, taskRunId: start.taskRunId, tdccSession: unusedTdccSession, signal,
  });
  try {
    const none: WorkflowDefinition = { id: FIXTURE_WORKFLOW_ID, requiresFinancialCommit: false, async run() {} };
    const opened = await childRpcCapabilities(silent.descriptor).open(request(none, new AbortController().signal));
    assert.deepEqual(opened.ports, {});
    opened.close();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(silent.sockets.length, 0, "a definition without a capability never dials the PGlite RPC");

    const committing: WorkflowDefinition = { ...none, requiresFinancialCommit: true };
    const controller = new AbortController();
    const opening = childRpcCapabilities(silent.descriptor).open(request(committing, controller.signal));
    await silent.firstConnection;
    const hungUp = new Promise<void>((resolve) => silent.sockets[0]!.once("close", () => resolve()));
    controller.abort();
    await assert.rejects(opening, /cancelled/u);
    await hungUp;
  } finally {
    await silent.close();
  }
});

test("a source serves the required ports, and the preview write port only to a definition that may write previews", async () => {
  const financialCommit = { commit: async () => { throw new Error("unused"); } } as unknown as WorkflowFinancialCommitPort;
  const previewWrite = {} as WorkflowPreviewWritePort;
  const accountIdentity = { continuity: async () => { throw new Error("unused"); } };
  const source = fixedCapabilities({ financialCommit, previewWrite, accountIdentity });
  const open = async (definition: WorkflowDefinition) => (await source.open({
    definition, workflowId: FIXTURE_WORKFLOW_ID, taskRunId: start.taskRunId, tdccSession: unusedTdccSession, signal: new AbortController().signal,
  })).ports;
  const committing: WorkflowDefinition = { id: FIXTURE_WORKFLOW_ID, requiresFinancialCommit: true, async run() {} };
  assert.deepEqual(await open(committing), { financialCommit });
  assert.deepEqual(
    await open({ ...committing, attachedPreviewProducts: ATTACHED_PREVIEW_PRODUCTS.esun }),
    { financialCommit, previewWrite },
  );
});

test("a definition that declares a capability fails its run without a PGlite descriptor", async () => {
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: true,
    async run() { throw new Error("unreachable"); },
  };
  // The core's start failure is classified like any other run failure.
  const expected = { kind: "failed", taskRunId: start.taskRunId, errorCode: "workflow-failed" };
  const terminal = (frames: unknown[]) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(frames.at(-1));
    if (frame.kind !== "failed") return frame;
    assert.deepEqual(
      [frame.diagnostic?.chain[0]?.type, frame.diagnostic?.chain[0]?.frames[0]?.file],
      ["Error", "src/lib/automation/server/app-workflow-worker-runtime.ts"],
      "the capability source refuses the run before the executor or the child RPC client is reached",
    );
    return { kind: frame.kind, taskRunId: frame.taskRunId, errorCode: frame.errorCode };
  };
  assert.deepEqual(terminal(await startRefusal((port) => runAppWorkflowWorker(start, {
    port, browser: hostPage, resolveDefinition: () => definition, capabilities: childRpcCapabilities(undefined),
  }))), expected);
  assert.deepEqual(
    terminal(await startRefusal((port) => runAppWorkflowWorkerThread({ port, workerData: exchangeRateStart }))),
    expected,
    "the thread gives a nonbrowser workflow without a descriptor no PGlite RPC",
  );
});

test("the worker thread turns its DevTools descriptor into the browser and refuses a missing or invalid one", async () => {
  const browserConnection = { endpoint: "http://127.0.0.1:9222", targetId: "fixture-target" };
  for (const workerData of [
    start,
    { ...start, browserConnection: { ...browserConnection, endpoint: "http://10.0.0.1:9222" } },
    { ...exchangeRateStart, browserConnection },
  ]) {
    assert.deepEqual(
      await startRefusal((port) => runAppWorkflowWorkerThread({ port, workerData })),
      REFUSED_START,
      JSON.stringify(workerData),
    );
  }
});

test("the worker thread refuses an invalid PGlite descriptor", async () => {
  const browserConnection = { endpoint: "http://127.0.0.1:9222", targetId: "fixture-target" };
  for (const workerData of [
    { ...exchangeRateStart, pgliteRpc: { ...pgliteRpc, token: "short" } },
    { ...exchangeRateStart, pgliteRpc: { endpoint: pgliteRpc.endpoint } },
    { ...start, browserConnection, pgliteRpc: { ...pgliteRpc, extra: true } },
  ]) {
    assert.deepEqual(
      await startRefusal((port) => runAppWorkflowWorkerThread({ port, workerData })),
      REFUSED_START,
      JSON.stringify(workerData),
    );
  }
});

test("worker terminal frame round-trips bounded product outcomes and rejects malformed products", () => {
  const products = [
    { typeId: "deposit", status: "success", itemCount: 2, committedCount: 2 },
    { typeId: "credit_card", status: "failed", itemCount: 1, committedCount: 0, errorCode: "source-collection-failed" },
    { typeId: "loan", status: "skipped", itemCount: 0, committedCount: 0, skipReason: "not_selected" },
  ];
  const summary = {
    status: "partial",
    counts: { itemCount: 3, committedCount: 2, sourceCaptureCount: 2 },
    products,
  } as const;
  const frame = parseAppWorkflowWorkerOutboundFrame({
    protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION,
    kind: "failed",
    taskRunId: "product-outcome-run",
    errorCode: "source-collection-failed",
    summary,
  });
  assert.equal(frame.kind, "failed");
  if (frame.kind !== "failed") return;
  assert.deepEqual(frame.summary, summary);
  assert.throws(() => parseAppWorkflowWorkerOutboundFrame({
    protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION,
    kind: "failed",
    taskRunId: "product-outcome-run",
    errorCode: "source-collection-failed",
    summary: {
      ...summary,
      products: [...products, { typeId: "fund", status: "failed", itemCount: 0, committedCount: 0, errorCode: "source-collection-failed", providerMessage: "private" }],
    },
  }), /protocol rejected/u, "unapproved fields are rejected by the worker protocol");
  assert.throws(() => parseAppWorkflowWorkerOutboundFrame({
    protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION,
    kind: "failed",
    taskRunId: "product-outcome-run",
    errorCode: "source-collection-failed",
    summary: { ...summary, products: [products[0], products[0]] },
  }), /protocol rejected/u, "duplicate product IDs are rejected");
});

test("nonbrowser exchange-rate worker derives its request through authenticated typed RPC", async () => {
  let readCalls = 0;
  const server = createPGliteChildRpcServer({
    provider: {
      operational: {
        exchangeRates: {
          async readExchangeRates() { readCalls += 1; return []; },
          async upsertExchangeRates() { throw new Error("No rates should be written without currencies."); },
        },
      },
      financial: {
        async request() { return { dailyHistory: [] }; },
      },
    } as never,
  });
  let worker: Worker | undefined;
  const steps: Array<number | undefined> = [];
  const codes: string[] = [];
  try {
    await server.ready;
    worker = new Worker(join(process.cwd(), "build-electron", "app-workflow-worker.cjs"), {
      workerData: {
        protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION,
        workflowId: "exchange-rates",
        taskRunId: "exchange-worker-run",
        input: null,
        pgliteRpc: {
          endpoint: server.env.OCTOPUSBEAK_PGLITE_CHILD_RPC_ENDPOINT,
          token: server.env.OCTOPUSBEAK_PGLITE_CHILD_RPC_TOKEN,
        },
      },
    });
    const activeWorker = worker;
    const terminal = new Promise<AppWorkflowWorkerOutboundFrame>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("Exchange-rate worker did not complete.")), 10_000);
      activeWorker.on("error", (error) => { clearTimeout(timeout); reject(error); });
      activeWorker.on("message", (value: unknown) => {
        const frame = parseAppWorkflowWorkerOutboundFrame(value);
        if (isCall(frame, "event")) {
          codes.push(frame.request.event.code);
          if (frame.request.event.code === "progress-update") steps.push(frame.request.event.completed);
          activeWorker.postMessage(reply(frame.callId));
        } else if (frame.kind === "completed" || frame.kind === "failed" || frame.kind === "cancelled") {
          clearTimeout(timeout);
          resolve(frame);
        }
      });
    });
    assert.equal((await terminal).kind, "completed");
    assert.deepEqual(steps, [0, 1, 3], "each sync step is a run event");
    assert.deepEqual(codes.slice(-1), ["run-completed"]);
    assert.equal(readCalls, 0, "a zero-currency overview needs no exchange-rate database read");
  } finally {
    if (worker) await worker.terminate();
    await server.close();
  }
});

test("Electron build emits the worker as an internal managed entry", () => {
  const workerBundle = join(process.cwd(), "build-electron", "app-workflow-worker.cjs");
  assert.ok(existsSync(workerBundle));
});

test("bundled internal worker validates workerData and returns a sanitized frame", async () => {
  const worker = new Worker(join(process.cwd(), "build-electron", "app-workflow-worker.cjs"), {
    workerData: { protocolVersion: 999, privateValue: "must-not-be-returned" },
  });
  const terminal = await new Promise<AppWorkflowWorkerOutboundFrame>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Bundled workflow worker did not reply.")), 5_000);
    worker.once("message", (value: unknown) => {
      clearTimeout(timeout);
      try { resolve(parseAppWorkflowWorkerOutboundFrame(value)); } catch (error) { reject(error); }
    });
    worker.once("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
    worker.once("exit", (code) => {
      if (code !== 0) {
        clearTimeout(timeout);
        reject(new Error("Bundled workflow worker exited unexpectedly."));
      }
    });
  });
  assert.deepEqual(terminal, {
    protocolVersion: 3,
    kind: "failed",
    taskRunId: null,
    errorCode: "protocol-invalid",
  });
  assert.equal(JSON.stringify(terminal).includes("must-not-be-returned"), false);
});

/**
 * A browser round's page from a stand-in context: with `devToolsPort` the
 * page publishes that loopback endpoint and `targetId`, as Chromium does;
 * without it the page exposes no worker connection.
 */
async function standInRound(devToolsPort?: number, targetId = "fixture-target") {
  const userDataDirectory = await mkdtemp(join(tmpdir(), "chromium-thread-host-"));
  const page = {} as never;
  const round = {
    page: {
      taskId: "chromium-thread-host-check",
      taskRunId: start.taskRunId,
      signal: new AbortController().signal,
      userDataDirectory,
      credentialCodec: null,
      launchPersistentContext: async (directory: string) => {
        if (devToolsPort !== undefined) await writeFile(join(directory, "DevToolsActivePort"), `${devToolsPort}\n/devtools/browser/fixture\n`);
        return {
          pages: () => [page],
          newCDPSession: async () => ({
            send: async () => ({ targetInfo: { type: "page", targetId } }),
            detach: async () => {},
          }),
          close: async () => {},
        } as never;
      },
    },
  } as const;
  return { round, close: () => rm(userDataDirectory, { recursive: true, force: true }) };
}

/** A loopback socket standing in for a page's DevTools endpoint; it records each dial and hangs up. */
async function devToolsEndpoint() {
  let dialled!: () => void;
  const firstDial = new Promise<void>((resolve) => { dialled = resolve; });
  const server = createServer((socket) => {
    dialled();
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    port: address.port,
    firstDial,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function within<T>(promise: Promise<T>, message: string, ms = 10_000): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_resolve, reject) => { timeout = setTimeout(() => reject(new Error(message)), ms); }),
  ]).finally(() => clearTimeout(timeout));
}

test("the Chromium thread host refuses a browser round's worker when its page exposes no connection", async () => {
  const { round, close } = await standInRound();
  try {
    let page: unknown;
    await chromiumThreadHost.hostRound(round, async (startWorker) => {
      assert.throws(() => startWorker({ start }), /connection is unavailable/u);
      page = "hosted";
    });
    assert.equal(page, "hosted", "the round still ran with its page open");
  } finally {
    await close();
  }
});

test("the Chromium thread host signs in with the signer it was given, and refuses the round without one", async () => {
  const appSignIn = {
    url: "https://bank.invalid/login",
    fields: [{ selector: "#password", value: "fixture-password" }],
    checkAnswer: "#answer",
    submit: "#submit",
    signedIn: { selector: "a", text: "登出" },
  };
  const { round, close } = await standInRound();
  try {
    const refused = new Error("the bank refused");
    const asked: unknown[] = [];
    const host = createChromiumThreadHost(async (...request) => {
      asked.push(request);
      throw refused;
    });
    const supervise = async () => assert.fail("a round without a session starts no worker");
    await assert.rejects(host.hostRound({ ...round, appSignIn }, supervise), refused);
    assert.deepEqual(asked, [[appSignIn, round.page.signal]]);
    await assert.rejects(chromiumThreadHost.hostRound({ ...round, appSignIn }, supervise), /cannot sign in for a source/u);
  } finally {
    await close();
  }
});

test("the Chromium thread host hands a browser workflow's thread its own page's DevTools target and the PGlite descriptor", async () => {
  const silent = await silentPgliteEndpoint();
  const { round, close } = await standInRound(9);
  try {
    await chromiumThreadHost.hostRound(round, async (startWorker) => {
      const dialing = startWorker({ start, pgliteRpc: silent.descriptor });
      try {
        await within(silent.firstConnection, "The thread never dialled its PGlite descriptor.");
        assert.throws(() => startWorker({ start }), /already started its worker/u, "a round starts one worker");
      } finally {
        await dialing.terminate();
      }
    });
  } finally {
    await close();
    await silent.close();
  }

  // A CTBC round whose PGlite child answers reaches the workflow's page, so
  // the thread dials the DevTools endpoint the round's own page published.
  const devTools = await devToolsEndpoint();
  const other = await devToolsEndpoint();
  const server = createPGliteChildRpcServer({ provider: { operational: {}, financial: { async request() { return null; } } } as never });
  const ctbc = await standInRound(devTools.port);
  const otherRound = await standInRound(other.port);
  let otherDialled = false;
  void other.firstDial.then(() => { otherDialled = true; });
  try {
    await server.ready;
    const ctbcStart = {
      ...start,
      input: inputForCheck(FIXTURE_WORKFLOW_ID, {
        [["LIBRETTO", "CLOUD", "CTBC", "USER", "ID"].join("_")]: "synthetic-user-id",
        [["LIBRETTO", "CLOUD", "CTBC", "ACCOUNT"].join("_")]: "synthetic-account",
        [["LIBRETTO", "CLOUD", "CTBC", "PASSWORD"].join("_")]: "synthetic-password",
      }),
    };
    const descriptor = {
      endpoint: server.env.OCTOPUSBEAK_PGLITE_CHILD_RPC_ENDPOINT,
      token: server.env.OCTOPUSBEAK_PGLITE_CHILD_RPC_TOKEN,
    };
    // Another round's page is open at the same time; its endpoint is never dialled.
    await chromiumThreadHost.hostRound(otherRound.round, async () => {
      await chromiumThreadHost.hostRound(ctbc.round, async (startWorker) => {
        const worker = startWorker({ start: ctbcStart, pgliteRpc: descriptor });
        worker.on("message", (value: unknown) => {
          const frame = parseAppWorkflowWorkerOutboundFrame(value);
          if (frame.kind === "call") worker.postMessage(reply(frame.callId));
        });
        try {
          await within(devTools.firstDial, "The thread never dialled its round's DevTools endpoint.");
        } finally {
          await worker.terminate();
        }
      });
    });
    assert.equal(otherDialled, false, "the thread dials only its own round's page");
  } finally {
    await ctbc.close();
    await otherRound.close();
    await devTools.close();
    await other.close();
    await server.close();
  }
});

test("worker runs a definition through typed ports and the bounded host request protocol", async () => {
  const channel = new MessageChannel();
  const observed: AppWorkflowWorkerOutboundFrame[] = [];
  let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
  const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
  let browserCalls = 0;
  let commitCalls = 0;
  const financialCommit: WorkflowFinancialCommitPort = {
    async execute(items) {
      const values = [...items];
      assert.equal(values[0]?.itemKey, "fixture-item");
      commitCalls += 1;
      return successfulCommit(values);
    },
  };
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: true,
    async run(context, input) {
      assert.deepEqual(input, start.input);
      await context.browser.withPage(async () => { browserCalls += 1; });
      assert.equal(context.text.decode(Uint8Array.of(0x41), "utf-8"), "A");
      await context.event("collection", "started", "fixture-started", { completed: 1, total: 1 });
      await context.verification.complete({
        ...contract,
        targets: contract.targets.map((target) => ({
          ...target,
          locator: { boundingBox: async () => ({ x: 0, y: 0, width: 80, height: 24 }) },
        })),
      });
      const committed = await context.financialCommit!.execute([runItem()]);
      assert.equal(committed.status, "completed");
      return { status: "completed", counts: { count: 1 } };
    },
  };

  channel.port2.on("message", (value: unknown) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(value);
    observed.push(frame);
    if (frame.kind === "completed" || frame.kind === "failed" || frame.kind === "cancelled") resolveTerminal(frame);
    if (isCall(frame, "humanAssistance")) {
      channel.port2.postMessage(reply(frame.callId, { status: "verified" }));
    } else if (isAcknowledgedCall(frame)) {
      channel.port2.postMessage(reply(frame.callId));
    }
  });

  try {
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: {
        async withPage(run) {
          return await run({} as never);
        },
      },
      capabilities: fixedCapabilities({ financialCommit }),
    });
    const terminal = await terminalReceived;
    assert.equal(terminal?.kind, "completed", observed.map((frame) => frame.kind === "failed" ? frame.errorCode : frame.kind).join(","));
    if (terminal?.kind === "completed") {
      assert.deepEqual(terminal.summary, { status: "completed", counts: { count: 1 } });
    }
    assert.equal(JSON.stringify(observed).includes("sensitive-fixture"), false);
    assert.deepEqual(eventCodes(observed), [
      "run-started",
      "fixture-started",
      "human-assistance-requested",
      "human-assistance-completed",
      "canonical-commit-started",
      "canonical-commit-completed",
      "run-completed",
    ]);
    assert.deepEqual(
      observed.flatMap((frame) => isCall(frame, "commitAttempt") ? [frame.request.attempt.phase] : []),
      ["started", "settled"],
    );
    assert.equal(observed.filter((frame) => isCall(frame, "humanAssistance")).length, 1);
    assert.equal(browserCalls, 1);
    assert.equal(commitCalls, 1);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("a browser workflow that needs only account identity reaches it through the authenticated RPC", async () => {
  const continuityRequest = {
    integrationNamespace: "fubon",
    sourceConnectionKey: `sha256:${"C".repeat(43)}`,
    identityEpochKey: `sha256:${"E".repeat(43)}`,
    stream: "domestic-deposit",
    identifier: { kind: "depository-account" as const, value: "1".repeat(14) },
  };
  const continued = { status: "continued", sourceAccountKey: `sha256:${"K".repeat(43)}` };
  const continuityRequests: unknown[] = [];
  const server = createPGliteChildRpcServer({
    provider: {
      operational: {},
      financial: {
        async request(operation: string, args: unknown[]) {
          assert.equal(operation, "financial.accountIdentity.continuity");
          continuityRequests.push(args[0]);
          return continued;
        },
      },
    } as never,
  });
  const channel = new MessageChannel();
  const terminal = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => {
    channel.port2.on("message", (value: unknown) => {
      const frame = parseAppWorkflowWorkerOutboundFrame(value);
      if (isAcknowledgedCall(frame)) {
        channel.port2.postMessage(reply(frame.callId));
      } else if (frame.kind === "completed" || frame.kind === "failed" || frame.kind === "cancelled") {
        resolve(frame);
      }
    });
  });
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: false,
    requiresAccountIdentity: true,
    async run(context) {
      assert.deepEqual(await context.accountIdentity!.continuity(continuityRequest as never), continued);
      return { status: "completed", counts: { count: 1 } };
    },
  };
  try {
    await server.ready;
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage(run) { return await run({} as never); } },
      capabilities: childRpcCapabilities({
        endpoint: server.env.OCTOPUSBEAK_PGLITE_CHILD_RPC_ENDPOINT,
        token: server.env.OCTOPUSBEAK_PGLITE_CHILD_RPC_TOKEN,
      }),
    });
    const frame = await terminal;
    assert.equal(frame.kind, "completed", JSON.stringify(frame));
    assert.deepEqual(continuityRequests, [continuityRequest]);
  } finally {
    channel.port1.close();
    channel.port2.close();
    await server.close();
  }
});

test("a workflow output that is not exactly a run result fails the run without crossing the worker", async () => {
  const channel = new MessageChannel();
  const terminal = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => {
    channel.port2.on("message", (value: unknown) => {
      const frame = parseAppWorkflowWorkerOutboundFrame(value);
      if (isAcknowledgedCall(frame)) {
        channel.port2.postMessage(reply(frame.callId));
      } else if (frame.kind === "completed" || frame.kind === "failed" || frame.kind === "cancelled") {
        resolve(frame);
      }
    });
  });
  const definition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: false,
    async run() {
      return { status: "completed", counts: { count: 1 }, accountNumber: "must-not-cross-worker-boundary" };
    },
  } as unknown as WorkflowDefinition;
  try {
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage(run) { return await run({} as never); } },
      capabilities: fixedCapabilities({}),
    });
    const frame = await terminal;
    assert.equal(frame.kind, "failed");
    assert.equal(frame.kind === "failed" ? frame.errorCode : null, "protocol-invalid");
    assert.equal(JSON.stringify(frame).includes("must-not-cross-worker-boundary"), false);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("a product failure inside a partial run appends one correlated diagnostic record", async () => {
  const channel = new MessageChannel();
  let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
  const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
  channel.port2.on("message", (value: unknown) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(value);
    if (isAcknowledgedCall(frame)) {
      channel.port2.postMessage(reply(frame.callId));
    } else if (frame.kind === "failed" || frame.kind === "completed" || frame.kind === "cancelled") {
      resolveTerminal(frame);
    }
  });
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: true,
    requiresProductCollection: true,
    productCollection: { provider: "fixture", productIds: ["deposit", "credit_card"] },
    async run(context) {
      return productRunResult(await context.products!.collect({
        deposit: async (product) => {
          product.stage(runItem());
          return { sourceCaptureCount: 1, rowCount: 1 };
        },
        credit_card: async () => { throw new TypeError("provider row 123-456-789 unreadable"); },
      }));
    },
  };
  const directory = await mkdtemp(join(tmpdir(), "octopus-worker-product-diagnostics-"));
  const diagnosticPath = join(directory, "workflow-failures.jsonl");
  const previousEnv = {
    OCTOPUSBEAK_WORKFLOW_DIAGNOSTICS_FILE: process.env.OCTOPUSBEAK_WORKFLOW_DIAGNOSTICS_FILE,
    OCTOPUSBEAK_APP_ROOT: process.env.OCTOPUSBEAK_APP_ROOT,
  };
  process.env.OCTOPUSBEAK_WORKFLOW_DIAGNOSTICS_FILE = diagnosticPath;
  process.env.OCTOPUSBEAK_APP_ROOT = process.cwd();
  try {
    await runAppWorkflowWorker({ ...start, input: { statementTypes: ["deposit", "credit_card"] } }, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage() { throw new Error("unused"); } },
      capabilities: fixedCapabilities({
        financialCommit: {
          async execute() {
            return {
              ...successfulCommit(),
              items: [{
                provider: "fixture", product: "fixture", itemKey: "fixture-item",
                status: "committed" as const, value: null, admissionSummaries: [], relationWarnings: [],
              }],
            };
          },
        },
      }),
    });
    const terminal = await terminalReceived;
    assert.equal(terminal.kind, "completed");
    const lines = (await readFile(diagnosticPath, "utf8")).trim().split("\n");
    assert.equal(lines.length, 1, "one product failure appends exactly one record");
    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    assert.equal(record.workflowId, FIXTURE_WORKFLOW_ID);
    assert.equal(record.taskRunId, "run-fixture-1");
    assert.equal(record.source, "workflow-worker");
    assert.equal(record.errorCode, "source-collection-failed");
    assert.equal(record.stage, "collection");
    assert.equal(record.statementType, "credit_card");
    const chain = (record.error as { chain: Array<{ type: string; frames: Array<{ file: string }> }> }).chain;
    assert.equal(chain[0]?.type, "TypeError");
    assert.equal(chain[0]?.frames[0]?.file, "src/lib/automation/server/app-workflow-worker.check.ts");
    assert.doesNotMatch(lines[0]!, /123-456-789|unreadable|sensitive-fixture/u);
  } finally {
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    channel.port1.close();
    channel.port2.close();
    await rm(directory, { recursive: true, force: true });
  }
});

test("worker failures cross the boundary only as a stable error code", async () => {
  const channel = new MessageChannel();
  let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
  const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
  channel.port2.on("message", (value: unknown) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(value);
    if (isAcknowledgedCall(frame)) {
      channel.port2.postMessage(reply(frame.callId));
    } else if (frame.kind === "failed" || frame.kind === "completed" || frame.kind === "cancelled") {
      resolveTerminal(frame);
    }
  });
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: false,
    async run() {
      throw new Error("provider returned account number 123-456-789 and raw invoice text");
    },
  };
  try {
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage() { throw new Error("unused"); } },
      capabilities: fixedCapabilities({}),
    });
    const terminal = await terminalReceived;
    assert.equal(terminal.kind, "failed");
    assert.equal(terminal.kind === "failed" ? terminal.errorCode : null, "workflow-failed");
    assert.equal(JSON.stringify(terminal).includes("123-456-789"), false);
    assert.equal(JSON.stringify(terminal).includes("raw invoice text"), false);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("a Cathay run that needs device registration keeps that code across the worker boundary", async () => {
  const channel = new MessageChannel();
  let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
  const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
  const frames: AppWorkflowWorkerOutboundFrame[] = [];
  channel.port2.on("message", (value: unknown) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(value);
    frames.push(frame);
    if (isAcknowledgedCall(frame)) {
      channel.port2.postMessage(reply(frame.callId));
    } else if (frame.kind === "failed" || frame.kind === "completed" || frame.kind === "cancelled") {
      resolveTerminal(frame);
    }
  });
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: false,
    async run(context) {
      await context.event("authentication", "advanced", "device-registration-required");
      throw new FailureCodeError("device-registration-required");
    },
  };
  try {
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage() { throw new Error("unused"); } },
      capabilities: fixedCapabilities({}),
    });
    const terminal = await terminalReceived;
    assert.equal(terminal.kind, "failed");
    assert.equal(terminal.kind === "failed" ? terminal.errorCode : null, "device-registration-required");
    assert.ok(eventCodes(frames).includes("device-registration-required"));
    assert.doesNotMatch(JSON.stringify(frames), /required workflow condition|private/u);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("worker keeps the observed failure stage across the validated IPC boundary", async () => {
  const cases = [
    { events: [{ stage: "authentication", outcome: "started", code: "authentication-started" }], name: "TimeoutError", expected: "authentication-timeout" },
    { events: [{ signal: "login-dialog-interrupted" }], name: "Error", expected: "authentication-dialog-interrupted" },
    { events: [{ signal: "human-assistance-failed" }], name: "Error", expected: "verification-failed" },
    {
      events: [{ signal: "human-assistance-failed" }, { stage: "authentication", outcome: "advanced", code: "login-dialog-dismissed" }],
      name: "Error",
      expected: "verification-failed",
    },
    {
      events: [{ signal: "solver-route-unavailable" }, { signal: "human-assistance-failed" }],
      name: "Error",
      expected: "verification-configuration-failed",
    },
    { events: [{ stage: "authentication", outcome: "advanced", code: "human-assistance-completed" }], name: "Error", expected: "authentication-failed" },
    { events: [{ stage: "collection", outcome: "failed", code: "current-balance-collection-failed" }], name: "Error", expected: "source-collection-failed" },
  ] as const;
  for (const scenario of cases) {
    const channel = new MessageChannel();
    let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
    const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
    const frames: AppWorkflowWorkerOutboundFrame[] = [];
    channel.port2.on("message", (value: unknown) => {
      const frame = parseAppWorkflowWorkerOutboundFrame(value);
      frames.push(frame);
      if (isAcknowledgedCall(frame)) {
        channel.port2.postMessage(reply(frame.callId));
      } else if (frame.kind === "failed" || frame.kind === "completed" || frame.kind === "cancelled") {
        resolveTerminal(frame);
      }
    });
    const definition: WorkflowDefinition = {
      id: FIXTURE_WORKFLOW_ID,
      requiresFinancialCommit: false,
      async run(context) {
        for (const step of scenario.events) {
          if ("signal" in step) await context.signalEvent(step.signal);
          else await context.event(step.stage, step.outcome, step.code);
        }
        const error = new Error("private-authentication-material must not cross the boundary");
        error.name = scenario.name;
        throw error;
      },
    };
    try {
      await runAppWorkflowWorker(start, {
        port: channel.port1,
        resolveDefinition: () => definition,
        browser: { async withPage() { throw new Error("unused"); } },
        capabilities: fixedCapabilities({}),
      });
      const terminal = await terminalReceived;
      assert.equal(terminal.kind === "failed" ? terminal.errorCode : terminal.kind, scenario.expected, JSON.stringify(scenario.events));
      assert.doesNotMatch(JSON.stringify(frames), /private-authentication-material/u);
    } finally {
      channel.port1.close();
      channel.port2.close();
    }
  }
});

test("SinoPac rejection crosses the worker boundary as an allowlisted typed terminal outcome", async () => {
  const channel = new MessageChannel();
  let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
  const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
  channel.port2.on("message", (value: unknown) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(value);
    if (isAcknowledgedCall(frame)) {
      channel.port2.postMessage(reply(frame.callId));
    } else if (frame.kind === "failed" || frame.kind === "completed" || frame.kind === "cancelled") {
      resolveTerminal(frame);
    }
  });
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: false,
    async run() {
      throw new CaptchaProviderRejectedError();
    },
  };
  try {
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage() { throw new Error("unused"); } },
      capabilities: fixedCapabilities({}),
    });
    const terminal = await terminalReceived;
    assert.equal(terminal.kind, "failed");
    assert.equal(terminal.kind === "failed" ? terminal.errorCode : null, "captcha-provider-rejected");
    assert.equal(JSON.stringify(terminal).includes("123-456-789"), false);
    assert.equal(JSON.stringify(terminal).includes("raw invoice text"), false);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("worker cancellation aborts a pending definition and emits no provider exception", async () => {
  const channel = new MessageChannel();
  const observed: AppWorkflowWorkerOutboundFrame[] = [];
  let resolveTerminal!: (frame: AppWorkflowWorkerOutboundFrame) => void;
  const terminalReceived = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => { resolveTerminal = resolve; });
  let started!: () => void;
  const hasStarted = new Promise<void>((resolve) => { started = resolve; });
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: false,
    async run(context) {
      started();
      await new Promise<void>((_resolve, reject) => {
        context.signal.addEventListener("abort", () => reject(new Error("account data in provider exception")), { once: true });
      });
    },
  };
  channel.port2.on("message", (value: unknown) => {
    const frame = parseAppWorkflowWorkerOutboundFrame(value);
    observed.push(frame);
    if (frame.kind === "completed" || frame.kind === "failed" || frame.kind === "cancelled") resolveTerminal(frame);
    if (isAcknowledgedCall(frame)) channel.port2.postMessage(reply(frame.callId));
  });
  try {
    const running = runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage() { throw new Error("unused"); } },
      capabilities: fixedCapabilities({}),
    });
    await hasStarted;
    channel.port2.postMessage({ protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION, kind: "cancel" });
    await running;
    const terminal = await terminalReceived;
    assert.equal(terminal.kind, "cancelled");
    assert.equal(observed.some((frame) => frame.kind === "failed" && JSON.stringify(frame).includes("account data")), false);
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

test("a settlement that finishes after cancellation still reaches the host", async () => {
  const channel = new MessageChannel();
  const observed: AppWorkflowWorkerOutboundFrame[] = [];
  const definition: WorkflowDefinition = {
    id: FIXTURE_WORKFLOW_ID,
    requiresFinancialCommit: true,
    async run(context) {
      await context.browser.withPage(async () => undefined);
      await context.financialCommit!.execute([runItem()], { signal: context.signal });
      context.signal.throwIfAborted();
    },
  };
  const financialCommit: WorkflowFinancialCommitPort = {
    // The canonical request stops at the next item boundary once the run is cancelled.
    async execute(_items, options) {
      await new Promise<void>((resolve) => {
        if (options?.signal?.aborted) resolve();
        else options?.signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      return {
        status: "cancelled", items: [], committedCount: 0, failedCount: 0,
        diagnostics: [{ provider: "fixture", product: "fixture", itemKey: "fixture-item", stage: "cancellation", errorCode: "cancelled", message: "cancelled" }],
      };
    },
  };
  // Like the supervisor: after asking the worker to stop, ACK only commit attempts.
  let stopping = false;
  const terminal = new Promise<AppWorkflowWorkerOutboundFrame>((resolve) => {
    channel.port2.on("message", (value: unknown) => {
      const frame = parseAppWorkflowWorkerOutboundFrame(value);
      observed.push(frame);
      if (frame.kind === "completed" || frame.kind === "failed" || frame.kind === "cancelled") resolve(frame);
      if (isCall(frame, "commitAttempt") || (isCall(frame, "event") && !stopping)) {
        channel.port2.postMessage(reply(frame.callId));
      }
      if (isCall(frame, "commitAttempt") && frame.request.attempt.phase === "started") {
        stopping = true;
        channel.port2.postMessage({ protocolVersion: APP_WORKFLOW_WORKER_PROTOCOL_VERSION, kind: "cancel" });
      }
    });
  });
  try {
    await runAppWorkflowWorker(start, {
      port: channel.port1,
      resolveDefinition: () => definition,
      browser: { async withPage(run) { return await run({} as never); } },
      capabilities: fixedCapabilities({ financialCommit }),
    });
    assert.equal((await terminal).kind, "cancelled");
    assert.deepEqual(
      observed.flatMap((frame) => isCall(frame, "commitAttempt") ? [frame.request.attempt] : []).map((attempt) =>
        attempt.phase === "settled" ? [attempt.phase, attempt.outcome] : [attempt.phase]),
      [["started"], ["settled", "cancelled"]],
    );
  } finally {
    channel.port1.close();
    channel.port2.close();
  }
});

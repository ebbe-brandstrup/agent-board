import { createRequire as __boardRequire } from 'node:module'; const require = __boardRequire(import.meta.url);

// plugins/pi/board-extension.mjs
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

// src/receiver/json-object.mjs
function jsonObjectOrUndefined(text) {
  try {
    const value = JSON.parse(text);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
  } catch {
    return void 0;
  }
}

// src/text-limit.mjs
var MAX_TEXT_BYTES = 1024 * 1024;

// src/receiver/harness-rows.mjs
var CLAUDE_HOOK_TIMEOUT_LIMIT_S = 2147483;
var HARNESS_ROWS = Object.freeze({
  claude: row({
    handOver: { by: "exit", stream: "stderr", status: 2 },
    prompt: { by: "json", field: "prompt" },
    session: { from: "event", field: "session_id" },
    run: { from: "event", field: "source", starts: ["startup", "resume", "fork"] },
    armedByEvents: true,
    background: { by: "env", name: "CLAUDE_CODE_ENTRYPOINT", only: ["cli", null] },
    ends: { by: "event", name: "SessionEnd", field: "reason", only: ["prompt_input_exit", "other"] },
    events: { UserPromptSubmit: "turn-started", PreToolUse: "in-turn", PostToolUse: "in-turn", Stop: "turn-ended", StopFailure: "turn-ended" },
    eventName: { from: "event", field: "hook_event_name" },
    maxBytes: 5e4,
    lineEndBytes: 1,
    longestWait: (CLAUDE_HOOK_TIMEOUT_LIMIT_S - 60) * 1e3,
    hook: { waits: false, output: "value" }
  }),
  pi: row({
    handOver: { by: "exit", stream: "stdout", status: 0 },
    prompt: { by: "message", field: "message", role: "user" },
    session: { from: "argument" },
    run: { from: "argument", starts: ["startup", "new", "resume", "fork"] },
    armedByEvents: true,
    background: { by: "always" },
    ends: { by: "event", name: "session_shutdown", field: "reason", only: ["quit"] },
    events: { agent_start: "turn-started", turn_start: "in-turn", agent_settled: "turn-ended" },
    eventName: { from: "argument" },
    maxBytes: MAX_TEXT_BYTES,
    lineEndBytes: 1,
    longestWait: Infinity,
    hook: { waits: false, output: "value" }
  }),
  codex: row({
    handOver: { by: "command", argv: ["codex", "queue", "--thread", "{session}", "--message", "{text}"] },
    prompt: { by: "json", field: "prompt" },
    session: { from: "event", field: "session_id" },
    run: { from: "none" },
    armedByEvents: false,
    background: { by: "always" },
    ends: { by: "none" },
    events: { UserPromptSubmit: "turn-started", PreToolUse: "in-turn", PostToolUse: "in-turn", Stop: "turn-ended", Interrupt: "turn-ended" },
    eventName: { from: "event", field: "hook_event_name" },
    maxBytes: 1e5,
    lineEndBytes: 1,
    longestWait: Infinity,
    hook: { waits: true, output: "nothing" }
  }),
  agy: row({
    handOver: { by: "exit", stream: "stdout-alone", status: 0 },
    prompt: { by: "transcript" },
    session: { from: "argument" },
    run: { from: "none" },
    armedByEvents: false,
    background: { by: "always" },
    ends: { by: "none" },
    events: { PreInvocation: "turn-started", PostInvocation: "in-turn", Stop: "turn-ended" },
    eventName: { from: "argument" },
    maxBytes: 9500,
    lineEndBytes: 2,
    longestWait: Infinity,
    hook: { waits: false, output: "value" }
  })
});
function row({ handOver, prompt, session, run: run2, armedByEvents, background, ends, events, eventName, maxBytes, lineEndBytes, longestWait, hook }) {
  return Object.freeze({ handOver: Object.freeze(handOver), prompt: Object.freeze(prompt), session: Object.freeze(session), run: Object.freeze(run2), armedByEvents, background: Object.freeze(background), ends: Object.freeze(ends), events: Object.freeze(events), eventName: Object.freeze(eventName), maxBytes, lineEndBytes, longestWait, hook: Object.freeze(hook) });
}

// src/receiver/prompts.mjs
function isPromptEvent(harness, input) {
  return PROMPT_EVENTS[harness.prompt.by]?.(harness.prompt, input) ?? true;
}
var PROMPT_EVENTS = {
  message: (prompt, input) => promptMessage(prompt, jsonObjectOrUndefined(input)) !== void 0
};
function promptMessage({ field, role }, event) {
  const message = event?.[field];
  return message?.role === role ? message : void 0;
}

// plugins/pi/board-extension.mjs
var PI = HARNESS_ROWS.pi;
var STATE_EVENTS = /* @__PURE__ */ new Set([...Object.keys(PI.events), PI.ends.name]);
var TURN_ENDS = new Set(Object.keys(PI.events).filter((name) => PI.events[name] === "turn-ended"));
function boardExtension(pi) {
  const receivers = /* @__PURE__ */ new Set();
  let shutDown = false;
  const startReceiver = (ctx, args, input) => {
    if (shutDown) return;
    const receiver = run("board-receive", ["--session", sessionOf(ctx), ...args], input);
    receivers.add(receiver.child);
    receiver.ended.then((ended) => {
      receivers.delete(receiver.child);
      if (shutDown) return;
      const { status, stdout } = ended;
      if (status !== 0) return tellRefusal(ctx, ended);
      const wake = wakeIn(stdout);
      if (wake !== void 0) pi.sendUserMessage(wake, { deliverAs: "followUp" });
    });
  };
  const recordState = async (name, event, ctx) => {
    const ended = await run("board-state", ["--session", sessionOf(ctx), "--event", name], JSON.stringify(event)).ended;
    if (ended.status !== 0) tellRefusal(ctx, ended);
  };
  const stopReceivers = () => {
    shutDown = true;
    for (const child of receivers) stopAndLetGo(child);
  };
  const alsoOn = {
    session_start: (event, ctx) => startReceiver(ctx, ["--session-start", event.reason], ""),
    message_start: (event, ctx) => {
      const input = JSON.stringify(event);
      if (isPromptEvent(PI, input)) startReceiver(ctx, [], input);
    },
    session_shutdown: stopReceivers
  };
  for (const name of /* @__PURE__ */ new Set([...STATE_EVENTS, ...Object.keys(alsoOn)])) {
    pi.on(name, async (event, ctx) => {
      alsoOn[name]?.(event, ctx);
      if (STATE_EVENTS.has(name)) await recordState(name, event, ctx);
      if (TURN_ENDS.has(name)) startReceiver(ctx, ["--event", name], "");
    });
  }
}
function run(command, args, input) {
  const child = spawn(process.execPath, [fileURLToPath(new URL(`${command}.mjs`, import.meta.url)), "--harness", "pi", ...args], { stdio: ["pipe", "pipe", "pipe"] });
  const out = { stdout: "", stderr: "" };
  child.stdout.on("data", (chunk) => {
    out.stdout += chunk;
  });
  child.stderr.on("data", (chunk) => {
    out.stderr += chunk;
  });
  child.stdin.on("error", () => {
  });
  child.stdin.end(input);
  const ended = new Promise((resolve) => {
    child.once("error", (error) => resolve({ status: null, stdout: "", stderr: error.message }));
    child.once("close", (status, signal) => resolve({ status, signal, ...out }));
  });
  return { child, ended };
}
var sessionOf = (ctx) => ctx.sessionManager.getSessionId();
function wakeIn(stdout) {
  try {
    const { text } = JSON.parse(stdout);
    return typeof text === "string" && text !== "" ? text : void 0;
  } catch {
    return void 0;
  }
}
function tellRefusal(ctx, { stderr, signal }) {
  const why = stderr.trim() || `the command was ended by ${signal ?? "an unknown cause"}`;
  ctx.ui.notify(`agent-board: ${why}`, "error");
}
function stopAndLetGo(child) {
  child.kill("SIGTERM");
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
  child.unref();
}
export {
  boardExtension as default
};

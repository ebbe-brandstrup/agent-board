import { createRequire as __boardRequire } from 'node:module'; const require = __boardRequire(import.meta.url);

// plugins/pi/board-extension.mjs
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

// src/deep-frozen.mjs
function deepFrozen(value) {
  if (value === null || typeof value !== "object") return value;
  return Object.freeze(Array.isArray(value) ? value.map(deepFrozen) : Object.fromEntries(Object.entries(value).map(([key, field]) => [key, deepFrozen(field)])));
}

// src/refusal.mjs
var BoardRefusal = class extends Error {
  /**
   * @param {string} code
   * @param {string} why
   * @param {Record<string, string>} [details]
   */
  constructor(code, why, details = {}) {
    super(why);
    this.name = "BoardRefusal";
    this.code = code;
    this.details = Object.freeze({ ...details });
  }
};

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
var CAPABILITIES = Object.freeze([
  "woken-idle",
  "woken-busy",
  "read-settled",
  "event-answer-composed",
  "reachable-at-start",
  "reachable-on-resume",
  "bare-idle-launch",
  "bare-idle-resume",
  "told-identity",
  "replying-without-approval",
  "run-known",
  "session-end-known",
  "owners-conversation-kept"
]);
var MECHANISM_KINDS = Object.freeze(["events", "instructed", "stated", "launch-rules"]);
var SESSION = "{session}";
var TEXT = "{text}";
var HARNESS_ROWS = Object.freeze({
  claude: row({
    handOver: { by: "exit", stream: "stderr", status: 2 },
    read: { by: "json", field: "prompt" },
    arms: { by: "every" },
    session: { from: "event", field: "session_id" },
    run: { from: "event", field: "source", starts: ["startup", "resume", "fork"] },
    conversations: "none",
    armedByEvents: true,
    background: { by: "env", name: "CLAUDE_CODE_ENTRYPOINT", only: ["cli", null] },
    ends: { by: "event", name: "SessionEnd", field: "reason", only: ["prompt_input_exit", "other"] },
    events: { UserPromptSubmit: "turn-started", PreToolUse: "in-turn", PostToolUse: "in-turn", Stop: "turn-ended", StopFailure: "turn-ended" },
    eventName: { from: "event", field: "hook_event_name" },
    maxBytes: 5e4,
    lineEndBytes: 1,
    earliestWake: 0,
    longestWait: (CLAUDE_HOOK_TIMEOUT_LIMIT_S - 60) * 1e3,
    hook: { waits: false, output: "systemMessage" },
    turns: { kept: "claude", prompted: ["UserPromptSubmit"] },
    capabilities: {
      "woken-idle": { kind: "events", proofs: ["CAP1"] },
      "woken-busy": { kind: "events", proofs: ["CAP2"] },
      "read-settled": { kind: "events", proofs: ["CAP3"] },
      "event-answer-composed": { offered: false, reason: "each hook runs a dedicated door command rather than sharing one composed event answer" },
      "reachable-at-start": { kind: "events", proofs: ["CAP1"] },
      "reachable-on-resume": { kind: "events", proofs: ["CAP1"] },
      "bare-idle-launch": { kind: "events", proofs: ["CAP1"] },
      "bare-idle-resume": { kind: "events", proofs: ["CAP1"] },
      "told-identity": { kind: "stated", proofs: ["A9"] },
      "replying-without-approval": { kind: "stated", proofs: ["A19"] },
      "run-known": { kind: "events", proofs: ["A15"] },
      "session-end-known": { kind: "events", proofs: ["CAP1"] },
      "owners-conversation-kept": { kind: "events", proofs: ["A41"] }
    }
  }),
  pi: row({
    handOver: { by: "exit", stream: "stdout", status: 0 },
    read: { by: "messages", field: "messages", request: "context", answered: { event: "message_end", field: "message", role: "assistant", stopReasons: ["stop", "length", "toolUse"] } },
    arms: { by: "message", field: "message", role: "user" },
    session: { from: "argument" },
    run: { from: "argument", starts: ["startup", "new", "resume", "fork"] },
    conversations: "none",
    armedByEvents: false,
    background: { by: "always" },
    ends: { by: "event", name: "session_shutdown", field: "reason", only: ["quit"] },
    events: { agent_start: "turn-started", turn_start: "in-turn", agent_settled: "turn-ended" },
    eventName: { from: "argument" },
    maxBytes: MAX_TEXT_BYTES,
    lineEndBytes: 1,
    earliestWake: 0,
    longestWait: Infinity,
    hook: { waits: false, output: "value" },
    turns: { kept: "pi", prompted: ["before_agent_start", "input"] },
    capabilities: {
      "woken-idle": { kind: "events", proofs: ["CAP1"] },
      "woken-busy": { kind: "events", proofs: ["CAP2"] },
      "read-settled": { kind: "events", proofs: ["CAP3"] },
      "event-answer-composed": { offered: false, reason: "each hook runs a dedicated door command rather than sharing one composed event answer" },
      "reachable-at-start": { kind: "events", proofs: ["CAP1"] },
      "reachable-on-resume": { kind: "events", proofs: ["CAP1"] },
      "bare-idle-launch": { kind: "events", proofs: ["CAP1"] },
      "bare-idle-resume": { kind: "events", proofs: ["CAP1"] },
      "told-identity": { kind: "stated", proofs: ["A9"] },
      "replying-without-approval": { kind: "stated", proofs: ["A19"] },
      "run-known": { kind: "events", proofs: ["A15"] },
      "session-end-known": { kind: "events", proofs: ["CAP1"] },
      "owners-conversation-kept": { kind: "events", proofs: ["A41"] }
    }
  }),
  codex: row({
    handOver: { by: "command", argv: ["codex", "queue", "--thread", SESSION, "--message", TEXT] },
    read: { by: "json", field: "prompt" },
    arms: { by: "every" },
    session: { from: "event", field: "session_id" },
    run: { from: "none" },
    conversations: "none",
    armedByEvents: false,
    background: { by: "always" },
    ends: { by: "none" },
    events: { UserPromptSubmit: "turn-started", PreToolUse: "in-turn", PostToolUse: "in-turn", Stop: "turn-ended", Interrupt: "turn-ended" },
    eventName: { from: "event", field: "hook_event_name" },
    maxBytes: 1e5,
    lineEndBytes: 1,
    earliestWake: 0,
    longestWait: Infinity,
    hook: { waits: true, output: "systemMessage" },
    turns: { kept: "codex", prompted: ["UserPromptSubmit"] },
    capabilities: {
      "woken-idle": { kind: "events", proofs: ["CAP1"] },
      "woken-busy": { kind: "events", proofs: ["CAP2"] },
      "read-settled": { kind: "events", proofs: ["CAP3"] },
      "event-answer-composed": { offered: false, reason: "each hook runs a dedicated door command rather than sharing one composed event answer" },
      "reachable-at-start": { offered: false, reason: "Codex runs SessionStart only at the first prompt, not at launch" },
      "reachable-on-resume": { kind: "events", proofs: ["CAP1"] },
      "bare-idle-launch": { offered: false, reason: "Codex fires no hook on a bare launch until the first prompt" },
      "bare-idle-resume": { offered: false, reason: "Codex fires no hook on a bare resume until the first prompt" },
      "told-identity": { kind: "stated", proofs: ["A9"] },
      "replying-without-approval": { kind: "stated", proofs: ["A19"] },
      "run-known": { kind: "stated", proofs: ["A15"] },
      "session-end-known": { kind: "events", proofs: ["CAP1"] },
      "owners-conversation-kept": { kind: "events", proofs: ["A41"] }
    }
  }),
  agy: row({
    handOver: { by: "exit", stream: "stdout-alone", status: 0 },
    read: { by: "transcript" },
    arms: { by: "every" },
    session: { from: "environment", name: "ANTIGRAVITY_SOURCE_METADATA", field: "conversationId" },
    run: { from: "process" },
    conversations: "agy",
    armedByEvents: false,
    background: { by: "always" },
    ends: { by: "none" },
    events: { PreInvocation: "turn-started", PostInvocation: "in-turn", Stop: "turn-ended" },
    eventName: { from: "argument" },
    maxBytes: 9500,
    lineEndBytes: 2,
    earliestWake: 1e3,
    longestWait: Infinity,
    hook: { waits: false, output: "value" },
    turns: { kept: "agy", prompted: ["PreInvocation"] },
    capabilities: {
      "woken-idle": { kind: "events", proofs: ["CAP1"] },
      "woken-busy": { kind: "events", proofs: ["CAP2"] },
      "read-settled": { kind: "events", proofs: ["CAP3"] },
      "event-answer-composed": { kind: "stated", proofs: ["A6", "A7"] },
      "reachable-at-start": { kind: "instructed", proofs: ["A8", "A22"] },
      "reachable-on-resume": { kind: "instructed", proofs: ["A8", "A23"] },
      "bare-idle-launch": { offered: false, reason: "agy fires no hook on a bare launch until the first prompt (R1)" },
      "bare-idle-resume": { offered: false, reason: "agy fires no hook on a bare resume until the first prompt (R2)" },
      "told-identity": { kind: "instructed", proofs: ["A9"] },
      "replying-without-approval": { kind: "launch-rules", proofs: ["A19", "A19a", "A19b", "A20", "A21", "A24"] },
      "run-known": { kind: "events", proofs: ["A15", "A16", "A17", "A17b", "A17c", "A25"] },
      "session-end-known": { offered: false, reason: "agy runs no SessionEnd hook and ends its background commands with itself on /exit or closed window; kill -9 is caught by the receiver parent watch (KNOWN_LIMITATIONS.md)" },
      "owners-conversation-kept": { kind: "events", proofs: ["A41"] }
    }
  })
});
var NEW_RUN = Object.freeze({ keptForItsHolder: false });
var RUN_OF_ITS_PROCESS = Object.freeze({ keptForItsHolder: true });
function row(fields) {
  return deepFrozen(fields);
}

// src/ids.mjs
import { randomBytes } from "node:crypto";
var ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
var TIME_CHARACTERS = 10;
var RANDOM_BYTES = 10;
var LATEST_TIME = 2 ** 48 - 1;
var ULID_SOURCE = "[0-7][0-9A-HJKMNP-TV-Z]{25}";
var BOARD_ID = new RegExp(`^${ULID_SOURCE}$`);
var RECORD_ID = new RegExp(`^(?<message>${ULID_SOURCE})(?:\\.(?<fact>[a-z]+))?$`);
var CONSTRUCTION = /* @__PURE__ */ Symbol("BoardId construction");
function ulid(time, random) {
  if (!Number.isInteger(time) || time < 0 || time > LATEST_TIME) throw new RangeError(`a ULID's time is a whole number of milliseconds from 0 to 2^48 - 1, not ${time}`);
  if (random?.length !== RANDOM_BYTES) throw new RangeError(`a ULID's random source is ${RANDOM_BYTES} bytes`);
  return timeCharacters(time) + randomCharacters(random);
}
var BoardId = class _BoardId {
  /** @type {string} the ULID; an own field, so ids compare structurally */
  text;
  /** Set only by the constructor, so no object built another way passes as a board id. */
  #brand = true;
  /** Not for callers: an id is made by `parse` or `fresh`. */
  constructor(construction, text) {
    if (construction !== CONSTRUCTION) throw new BoardRefusal("bad-record", "a board id is made by BoardId.parse or BoardId.fresh");
    this.text = text;
    Object.freeze(this);
  }
  /**
   * @param {unknown} text
   * @returns {BoardId}
   * @throws {BoardRefusal} `bad-record` for anything but a canonical ULID
   */
  static parse(text) {
    if (typeof text !== "string" || !BOARD_ID.test(text)) throw new BoardRefusal("bad-record", `a message id is a ULID in capitals, not ${JSON.stringify(text) ?? "nothing"}`);
    return new _BoardId(CONSTRUCTION, text);
  }
  /**
   * @param {import('./system-clock.mjs').Clock} clock the clock whose time the id is stamped with
   * @returns {BoardId} an id for the clock's time and fresh random bytes
   */
  static fresh(clock) {
    return new _BoardId(CONSTRUCTION, ulid(clock.now(), randomBytes(RANDOM_BYTES)));
  }
  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` or `fresh` */
  static isBoardId(value) {
    return typeof value === "object" && value !== null && #brand in value;
  }
  /** @returns {string} the ULID */
  toString() {
    return this.text;
  }
  /** @returns {string} the ULID, so a board id serialises as its text */
  toJSON() {
    return this.text;
  }
  /** @param {unknown} other @returns {boolean} whether `other` is a board id with the same text */
  equals(other) {
    return _BoardId.isBoardId(other) && other.toString() === this.text;
  }
  /** @returns {string} the id's 128 bits as 32 lower-case hexadecimal digits, the time's 48 first */
  hex() {
    let bits = 0n;
    for (const character of this.text) bits = bits << 5n | BigInt(ALPHABET.indexOf(character));
    return bits.toString(16).padStart(32, "0");
  }
  /**
   * @param {string} kind a fact's kind, lower-case letters
   * @returns {string} the id of the fact of that kind about this message, which `parseRecordId` reads back
   */
  factId(kind) {
    return `${this.text}.${kind}`;
  }
};
function timeCharacters(time) {
  let remaining = time;
  let written = "";
  for (let index = 0; index < TIME_CHARACTERS; index += 1) {
    written = ALPHABET[remaining % 32] + written;
    remaining = Math.floor(remaining / 32);
  }
  return written;
}
function randomCharacters(random) {
  let bits = 0n;
  for (const byte of random) bits = bits << 8n | BigInt(byte);
  let written = "";
  for (let index = 0; index < RANDOM_BYTES * 8 / 5; index += 1) {
    written = ALPHABET[Number(bits & 31n)] + written;
    bits >>= 5n;
  }
  return written;
}

// src/member-id.mjs
var SEGMENT_SOURCE = "[A-Za-z0-9_-]+";
var SEGMENT = new RegExp(`^${SEGMENT_SOURCE}$`);
var MEMBER_ID_SOURCE = `${SEGMENT_SOURCE}(?:/${SEGMENT_SOURCE})*`;
var MAX_SEGMENT_LENGTH = 64;
var MAX_MEMBER_ID_LENGTH = 255;
var CONSTRUCTION2 = /* @__PURE__ */ Symbol("MemberId construction");
var MemberId = class _MemberId {
  /** @type {readonly string[]} the segments, frozen; an own field, so ids compare structurally */
  segments;
  /** Set only by the constructor, so no object built another way passes as a member id. */
  #brand = true;
  /**
   * Not for callers: an id is made by `parse` or `fromSubjectTokens`.
   *
   * @throws {BoardRefusal} `bad-member` when called from outside this module
   */
  constructor(construction, segments) {
    if (construction !== CONSTRUCTION2) {
      throw new BoardRefusal("bad-member", "a member id is made by MemberId.parse or MemberId.fromSubjectTokens");
    }
    this.segments = Object.freeze([...segments]);
    Object.freeze(this);
  }
  /**
   * @param {unknown} text a member id written with `/` between its segments
   * @returns {MemberId}
   * @throws {BoardRefusal} `bad-member` for anything but such text
   */
  static parse(text) {
    return new _MemberId(CONSTRUCTION2, segmentsOf(text, "/"));
  }
  /**
   * @param {unknown} text a member id written as subject tokens, with `.` between its segments
   * @returns {MemberId}
   * @throws {BoardRefusal} `bad-member` for anything but such text
   */
  static fromSubjectTokens(text) {
    return new _MemberId(CONSTRUCTION2, segmentsOf(text, "."));
  }
  /** @returns {string} the id with `/` between its segments, which `parse` reads back */
  toString() {
    return this.segments.join("/");
  }
  /** @returns {string} the segments joined with `.`, which `fromSubjectTokens` reads back */
  toSubjectTokens() {
    return this.segments.join(".");
  }
  /** @returns {string[]} a fresh array of the segments, one folder name each */
  toPath() {
    return [...this.segments];
  }
  /** @returns {string} the `/` form, so a member id serialises as its text */
  toJSON() {
    return this.toString();
  }
  /** @param {unknown} other @returns {boolean} whether `other` is a member id with the same segments */
  equals(other) {
    return _MemberId.isMemberId(other) && other.toString() === this.toString();
  }
  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` or `fromSubjectTokens` */
  static isMemberId(value) {
    return typeof value === "object" && value !== null && #brand in value;
  }
};
function segmentsOf(text, separator) {
  if (typeof text !== "string") {
    throw new BoardRefusal("bad-member", `a member id is text, not ${describe(text)}`);
  }
  const segments = text.split(separator);
  const invalid = segments.find((segment) => !SEGMENT.test(segment));
  if (invalid !== void 0) {
    throw new BoardRefusal(
      "bad-member",
      `${JSON.stringify(text)} is not a member id: each segment between "${separator}" must be one or more of A-Z, a-z, 0-9, "_" and "-"`
    );
  }
  if (segments.some((segment) => segment.length > MAX_SEGMENT_LENGTH)) {
    throw new BoardRefusal("bad-member", `${JSON.stringify(text)} is not a member id: each segment is at most ${MAX_SEGMENT_LENGTH} characters`);
  }
  if (text.length > MAX_MEMBER_ID_LENGTH) {
    throw new BoardRefusal("bad-member", `a member id is at most ${MAX_MEMBER_ID_LENGTH} characters, and ${JSON.stringify(text)} is ${text.length}`);
  }
  return segments;
}
function describe(value) {
  if (value === null) return "null";
  return Array.isArray(value) ? "an array" : typeof value;
}

// src/retirement.mjs
function whereToWriteInstead(retired, successor) {
  return `${successor} takes the place of ${retired}: any other member writes to ${successor} instead, which takes a grant to address it`;
}
var WHAT_RETIRING_DOES = "is retired: a message posted to it is refused, and what it had not read is returned to its senders";
var MEANING_OF_THE_RETIRED = `A member with a \`retiredTo\` ${WHAT_RETIRING_DOES}; ${whereToWriteInstead("that member", "the successor in `retiredTo`")}.`;

// src/outcomes.mjs
var RECIPIENTS_OUTCOME = "read";
var OUTCOMES = Object.freeze({
  [RECIPIENTS_OUTCOME]: { endsUnread: true },
  returned: { endsUnread: true },
  undeliverable: { endsUnread: false }
});
var OUTCOME_KINDS = Object.freeze(Object.keys(OUTCOMES));
var KINDS_ENDING_UNREAD = Object.freeze(OUTCOME_KINDS.filter((kind) => OUTCOMES[kind].endsUnread));
function meaningOfReturned(member, successor) {
  return `${member} was retired while the board held no read of this message, though one that only listens may have handled it, so ask before giving the work out again; ${whereToWriteInstead(member, successor)}; the text stays on the board, and \`board show\` gives it; a session already handed it may still read it, and a read recorded later means it was read after all.`;
}
function meaningOfUndeliverable(state) {
  return `No session of the member was in reach to read this message for the board's bound while the member was ${state}: it stays on the board unread, a session it was handed may still hold it and read it later, and it reaches the member's next session or run that may read it, without being sent again; posting it again makes a second message the member will read as well, while posting it with the same --id is the same message and changes nothing; and a read recorded later means it was read after all.`;
}

// src/short-line.mjs
var MAX_SHORT_LINE_LENGTH = 256;
var BREAKS_OR_CONTROLS = /[\p{Cc}\u2028\u2029]/u;
function isShortLine(value) {
  return isLineWithin(value, MAX_SHORT_LINE_LENGTH);
}
function isLineWithin(value, most) {
  return typeof value === "string" && value !== "" && value.length <= most && !BREAKS_OR_CONTROLS.test(value);
}

// src/absolute-path.mjs
var MAX_PATH_LENGTH = 1024;
function isAbsolutePath(value) {
  return isLineWithin(value, MAX_PATH_LENGTH) && value.startsWith("/");
}

// src/attachments.mjs
var MAX_ATTACHMENTS = 16;
var MAX_ESCAPED_BYTES = 6;
var MAX_ATTACHMENTS_BYTES = '"attachments":[],'.length + MAX_ATTACHMENTS * (MAX_PATH_LENGTH * MAX_ESCAPED_BYTES + '"",'.length);

// src/time-forms.mjs
function timeText(ms) {
  return new Date(ms).toISOString();
}
function msOfTime(text) {
  return Date.parse(text);
}

// src/shape.mjs
var TYPES = {
  text: { accepts: (value) => typeof value === "string" && value !== "", described: "non-empty text" },
  string: { accepts: (value) => typeof value === "string", described: "text" },
  line: { accepts: isShortLine, described: `one line of text of at most ${MAX_SHORT_LINE_LENGTH} characters` },
  path: { accepts: isAbsolutePath, described: `an absolute path of one line and at most ${MAX_PATH_LENGTH} characters` },
  boolean: { accepts: (value) => typeof value === "boolean", described: "true or false" },
  list: { accepts: Array.isArray, described: "a list" },
  object: { accepts: isJsonObject, described: "a JSON object" },
  time: { accepts: isTime, described: "a UTC time as Date#toISOString writes it, with a four-digit year" },
  milliseconds: { accepts: isPositiveInteger, described: "a whole number of milliseconds above 0" },
  "positive-integer": { accepts: isPositiveInteger, described: "a whole number above 0" },
  count: { accepts: (value) => Number.isSafeInteger(value) && value >= 0, described: "a whole number from 0" }
};
var TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function isTime(value) {
  return typeof value === "string" && TIME.test(value) && timeText(msOfTime(value)) === value;
}
function isPositiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}
function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// src/post-fields.mjs
var MAX_FIELDS = 16;
var MAX_FIELD_KEY_LENGTH = 64;
var MAX_ESCAPED_BYTES2 = 6;
var MAX_REFERENCE_BYTES = JSON.stringify({ source: "", id: "" }).length + 2 * MAX_SHORT_LINE_LENGTH * MAX_ESCAPED_BYTES2 + ",".length;
var MAX_FIELDS_BYTES = '{"typed":[]}'.length + MAX_FIELDS * (MAX_FIELD_KEY_LENGTH + '"":,'.length) + 2 * MAX_FIELDS * MAX_REFERENCE_BYTES;

// src/records.mjs
var STATE_MEANINGS = Object.freeze({
  working: "The member's session is in a turn; a message posted to it now reaches the session where its receiver is attached, and otherwise waits on the board unread for the member's next session or run; it need not be posted again.",
  listening: "A receiver of the member's is attached, or its heartbeat is live, so a message posted to it now is handed to the member when it next looks for its messages; it need not be posted again.",
  deaf: "The member has no receiver attached and its session is not in a turn, so a message posted to it waits on the board unread until the member's next session or run takes it; it need not be posted again.",
  offline: "The member's harness has ended, so a message posted to it waits on the board unread until the member's next session or run takes it; it need not be posted again."
});
var MEMBER_STATES = Object.freeze(Object.keys(STATE_MEANINGS));
var NO_FORWARDER = "no-forwarder";
var UNREACHABLE = "unreachable";
var QUEUED_MEANINGS = Object.freeze({
  [NO_FORWARDER]: "The request is on the board, and no forwarder was found to take it.",
  [UNREACHABLE]: "The request is on the board, and whether a forwarder has taken it could not be seen, for the reason `why` gives."
});
var QUEUED_REASONS = Object.freeze(Object.keys(QUEUED_MEANINGS));
var QUEUED_REQUESTS = Object.freeze({
  fact: "The fact is recorded once a forwarder takes the request, unless it refuses it, and need not be asked for again; where it stays unrecorded, tell whoever runs the board.",
  post: "The post is delivered once a forwarder takes it, unless it refuses it, and need not be posted again: posting it again makes a second message, unless --id gives its id. `board facts` shows it `delivered` once it is; where it stays undelivered, tell whoever runs the board.",
  read: "The read is recorded once a forwarder takes it, unless it refuses it, and need not be asked for again. `board facts` shows the message `read` once it is; where it stays unread, tell whoever runs the board."
});
var FACTS = Object.freeze({
  delivered: { fields: {} },
  read: { fields: {} },
  answered: { fields: {} },
  undeliverable: { fields: { state: "text", since: "time?" }, means: ({ state }) => meaningOfUndeliverable(state) },
  returned: { fields: { successor: "text" }, means: ({ by, successor }) => meaningOfReturned(by, successor) }
});
var FACT_KINDS = Object.freeze(Object.keys(FACTS));
var RECURRING_FACTS = Object.freeze({
  filed: Object.freeze({ thread: "text" }),
  placed: Object.freeze({ project: "line?", effort: "line?" }),
  finished: Object.freeze({}),
  reopened: Object.freeze({})
});
var CARRIED_FIELDS = Object.freeze([...new Set([...Object.values(FACTS).map(({ fields }) => fields), ...Object.values(RECURRING_FACTS)].flatMap(Object.keys))]);
var VERIFIED_BY = Object.freeze(["os-user", "credential", "grants-alone", "recorded"]);
var FILED_BY = Object.freeze(["agent", "default", "unfiled", "aside"]);
var FACT = { id: "text", fact: "text", about: "text", by: "text", at: "time" };
var NUMBERED = { ...FACT, number: "positive-integer" };

// src/receiver/frame.mjs
var VOUCHED = Object.freeze({
  "os-user": "verified by the board by its operating-system user",
  credential: "verified by the board by its credential",
  "grants-alone": "not verified, taken by the board on the grants alone",
  recorded: "not verified, recorded by the member whose session it was typed into"
});
var UNREADABLE = "cannot be read";
var JSON_STRING = '"(?:[^"\\\\]|\\\\.)*"';
var JSON_FIELDS = '\\{"[a-z][^\\n]*\\}';
var JSON_LIST = '\\["[^\\n]*"\\]';
var CARRIED = `(?:, project ${JSON_STRING})?(?:, effort ${JSON_STRING})?(?:, its sender's fields ${JSON_FIELDS})?(?:, attachments ${JSON_LIST})?`;
var HEADER = new RegExp(`Message (?<id>${ULID_SOURCE}) (?:on thread (?<thread>${ULID_SOURCE}) from (?<from>${MEMBER_ID_SOURCE}), (?:${Object.values(VOUCHED).join("|")})${CARRIED}, \\d+ characters follow|${UNREADABLE}):\\n`, "g");
var LEFT_OUT_IN_PART = Object.freeze({ fields: "its sender's fields", attachments: "its attachments" });
var BETWEEN_FRAMES = "\n\n";
function waitingLine(waiting) {
  return waiting === 1 ? "[1 more message is waiting on the board; it comes in a wake that follows.]" : `[${waiting} more messages are waiting on the board; they come in the wakes that follow.]`;
}
var WAITING_LINE = `${BETWEEN_FRAMES}${waitingLine(Number.MAX_SAFE_INTEGER)}`;
function framedMessages(prompt) {
  const first = /* @__PURE__ */ new Map();
  for (const { groups } of framesIn(withLineFeeds(prompt))) if (!first.has(groups.id)) first.set(groups.id, groups);
  return [...first.values()].map(({ id, thread, from }) => from === void 0 ? { id: BoardId.parse(id) } : { id: BoardId.parse(id), thread: BoardId.parse(thread), from: MemberId.parse(from) });
}
var withLineFeeds = (text) => text.replaceAll("\r\n", "\n");
function framesIn(text) {
  return [...text.matchAll(HEADER)].flatMap(({ index, groups, 0: header }) => {
    const closing = closingLine(groups.id);
    const at = text.indexOf(closing, index + header.length - 1);
    return at === -1 ? [] : [{ groups, start: index, end: at + closing.length }];
  });
}
function framedIds(prompt) {
  return framedMessages(prompt).map(({ id }) => id);
}
function closingLine(id) {
  return `
End of message ${id}.`;
}

// src/receiver/reads.mjs
var NOTHING_READ_YET = Object.freeze({ asked: void 0, answered: Object.freeze(/* @__PURE__ */ new Set()) });
function afterRequestEvent(harness, reading, { name, input }) {
  const { request, answered } = harness.read;
  if (request === void 0) return { reading };
  if (name === request) return { reading: { ...reading, asked: input } };
  if (name !== answered.event || reading.asked === void 0 || !isAnswer(answered, input)) return { reading };
  const read = unansweredPart(harness.read, reading.asked, reading.answered);
  return { reading: { ...reading, asked: void 0 }, ...read === void 0 ? {} : { read } };
}
function afterReadAnswered(reading, { read, queued, refused, kept }) {
  return { ...reading, answered: /* @__PURE__ */ new Set([...reading.answered, ...read, ...queued, ...refused.map(({ id }) => id), ...kept]) };
}
function unansweredPart({ field }, asked, answered) {
  const request = jsonObjectOrUndefined(asked);
  if (!Array.isArray(request?.[field])) return asked;
  const unanswered = request[field].filter((message) => framedIds(shownText(message)).some((id) => !answered.has(id.toString())));
  return unanswered.length === 0 ? void 0 : JSON.stringify({ ...request, [field]: unanswered });
}
function isAnswer(answered, input) {
  const message = jsonObjectOrUndefined(input)?.[answered.field];
  return message?.role === answered.role && answered.stopReasons.includes(message.stopReason);
}
function armsReceiver(harness, input) {
  return ARMING_EVENTS[harness.arms.by](harness.arms, jsonObjectOrUndefined(input));
}
var ARMING_EVENTS = {
  every: () => true,
  message: ({ field, role }, event) => event?.[field]?.role === role
};
function shownText(message) {
  if (typeof message?.summary === "string") return message.summary;
  const { content } = message ?? {};
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n");
}

// src/pi/steps.mjs
var PI = HARNESS_ROWS.pi;
var STATE_EVENTS = /* @__PURE__ */ new Set([...Object.keys(PI.events), PI.ends.name]);
var TURN_ENDS = new Set(Object.keys(PI.events).filter((name) => PI.events[name] === "turn-ended"));
var REQUEST_EVENTS = /* @__PURE__ */ new Set([PI.read.request, PI.read.answered.event]);
var SESSION_START = "session_start";
var MESSAGE_START = "message_start";
var INPUT = "input";
var TURN_BEGINS = "before_agent_start";
var PI_EVENTS = Object.freeze([.../* @__PURE__ */ new Set([SESSION_START, INPUT, TURN_BEGINS, MESSAGE_START, ...STATE_EVENTS, ...REQUEST_EVENTS])]);
function stepsOn(name, event, { handAgain = [] } = {}) {
  return [
    ...stepsBefore(name, event),
    ...REQUEST_EVENTS.has(name) ? [{ step: "read" }] : [],
    ...STATE_EVENTS.has(name) ? [recordState(handAgain)] : [],
    ...TURN_ENDS.has(name) ? [{ step: "start-receiver", args: ["--event", name] }, { step: "file-turn" }] : []
  ];
}
function recordState(handAgain) {
  return handAgain.length === 0 ? { step: "record-state" } : { step: "record-state", args: ["--hand-again", handAgain.join(",")] };
}
function stepsBefore(name, event) {
  if (name === SESSION_START) return [{ step: "start-receiver", args: ["--session-start", event?.reason] }];
  if (name === MESSAGE_START && armsReceiver(PI, JSON.stringify(event))) return [{ step: "start-receiver", args: [] }];
  if (name === PI.ends.name) return [{ step: "stop-receivers" }];
  if (name === TURN_BEGINS || name === INPUT && joinsATurn(event)) return [{ step: "tell-prompt" }];
  return [];
}
function joinsATurn(event) {
  return event?.source === "interactive" && event.streamingBehavior !== void 0;
}
function stepTaken(step, { sessionEnded }) {
  return !(sessionEnded && step.step === "start-receiver");
}
function receiverEndMeans(ended, { sessionEnded }) {
  if (sessionEnded) return {};
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const { text: wake, handedOver } = jsonOf(ended.stdout) ?? {};
  return typeof wake === "string" && wake !== "" ? { send: wake, ids: Array.isArray(handedOver) ? handedOver.map(String) : [] } : {};
}
function readEndMeans(ended) {
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const answer = jsonOf(ended.stdout) ?? {};
  if (answer.onBoard === false) return {};
  const { read, queued, refused, kept } = answer;
  if (![read, queued, refused, kept].every(Array.isArray)) return { tell: "agent-board: board-read answered with no read" };
  const told = ended.stderr.trim();
  return { answer: { read, queued, refused, kept }, ...told === "" ? {} : { tell: `agent-board: ${told}` } };
}
function stateEndMeans(ended) {
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const { released } = jsonOf(ended.stdout) ?? {};
  const told = ended.stderr.trim();
  return { ...Array.isArray(released) ? { released: released.map(String) } : {}, ...told === "" ? {} : { tell: `agent-board: ${told}` } };
}
function turnEndMeans(ended) {
  if (ended.status !== 0) return { tell: whyNotAnswered(ended) };
  const { context } = jsonOf(ended.stdout) ?? {};
  const told = ended.stderr.trim();
  return { ...typeof context === "string" ? { context } : {}, ...told === "" ? {} : { tell: `agent-board: ${told}` } };
}
function whyNotAnswered({ stderr, signal }) {
  return `agent-board: ${stderr.trim() || `the command was ended by ${signal ?? "an unknown cause"}`}`;
}
function jsonOf(text) {
  try {
    const value = JSON.parse(text);
    return value?.constructor === Object ? value : void 0;
  } catch {
    return void 0;
  }
}

// src/pi/taken-back.mjs
var PI2 = HARNESS_ROWS.pi;
var KEPT_ENTRY = "agent-board-taken-back";
var NOTHING_SENT = Object.freeze({ sent: Object.freeze(/* @__PURE__ */ new Set()), takenBack: Object.freeze(/* @__PURE__ */ new Set()), asked: Object.freeze(/* @__PURE__ */ new Set()), userStarted: false, aborted: false });
function afterWakeSent(state, ids) {
  return frozen({ ...state, sent: /* @__PURE__ */ new Set([...state.sent, ...ids]) });
}
function afterReleased(state, ids) {
  const done = ids.filter((id) => state.asked.has(id));
  const after = frozen({ ...state, takenBack: without(state.takenBack, done), asked: without(state.asked, done) });
  return keptIfChanged(state, { state: after });
}
function atSessionStart(reason, entries) {
  if (PI2.run.starts.includes(reason)) return NOTHING_SENT;
  const kept = entries.filter((entry) => entry?.type === "custom" && entry.customType === KEPT_ENTRY).at(-1)?.data?.takenBack;
  const ids = Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : [];
  return frozen({ ...NOTHING_SENT, takenBack: new Set(ids) });
}
function afterPiEvent(state, { name, event, pending = false, entries }) {
  const after = TURN_ENDS.has(name) ? atTurnEnd(state, pending) : { state: STEPS[name]?.(state, event, entries) ?? state, handAgain: [] };
  return keptIfChanged(state, after);
}
function keptIfChanged(before, after) {
  return sameIds(before.takenBack, after.state.takenBack) ? after : { ...after, keep: [...after.state.takenBack] };
}
function without(set, ids) {
  return new Set([...set].filter((id) => !ids.includes(id)));
}
function sameIds(before, after) {
  return before.size === after.size && [...before].every((id) => after.has(id));
}
var STEPS = {
  session_start: (_state, event, entries) => atSessionStart(event?.reason, entries?.() ?? []),
  input: (state, event) => event?.source === "interactive" ? frozen({ ...state, userStarted: true }) : state,
  message_start: (state, event) => event?.message?.role === "user" ? withEntered(state, framedIds(shownText(event.message)).map(String)) : state,
  message_end: (state, event) => event?.message?.role === "assistant" ? frozen({ ...state, aborted: event.message.stopReason === "aborted" }) : state
};
function withEntered(state, ids) {
  return frozen({ ...state, sent: without(state.sent, ids), takenBack: without(state.takenBack, ids), asked: without(state.asked, ids) });
}
function atTurnEnd(state, pending) {
  const theUsersTurnAnswered = state.userStarted && !state.aborted;
  const handAgain = theUsersTurnAnswered ? [...state.takenBack].filter((id) => !state.sent.has(id)) : [];
  const takenNow = pending ? [] : [...state.sent];
  const next = frozen({
    sent: pending ? state.sent : /* @__PURE__ */ new Set(),
    takenBack: /* @__PURE__ */ new Set([...state.takenBack, ...takenNow]),
    asked: /* @__PURE__ */ new Set([...without(state.asked, takenNow), ...handAgain]),
    userStarted: false,
    aborted: false
  });
  return { state: next, handAgain };
}
function frozen({ sent, takenBack, asked, userStarted, aborted }) {
  return Object.freeze({ sent: Object.freeze(new Set(sent)), takenBack: Object.freeze(new Set(takenBack)), asked: Object.freeze(new Set(asked)), userStarted, aborted });
}

// src/turn-record.mjs
var MAX_KEPT = 64;
var MAX_KEPT_BYTES = 2 * MAX_TEXT_BYTES;
var EMPTY_TURN_RECORD = deepFrozen({ prompts: [], said: { reply: [], messages: {} }, declared: [], posts: [], asks: [], filed: [], untold: [] });

// src/turns/turn-log.mjs
function turnLog() {
  const turns = [];
  const last = () => turns.at(-1);
  const going = () => last()?.ended === void 0 ? last() : void 0;
  const change = (turn, fields) => {
    if (turn !== void 0) turns[turns.length - 1] = { ...turn, ...fields };
  };
  return {
    begin: (id) => {
      change(going(), { ended: "cut" });
      turns.push({ id, prompts: [], reply: void 0, ended: void 0 });
    },
    given: (prompt) => change(going(), { prompts: [...going()?.prompts ?? [], prompt] }),
    said: (reply) => change(last()?.ended === "whole" ? void 0 : last(), { reply, ended: void 0 }),
    end: (ended) => change(going(), { ended }),
    takenBack: () => {
      if (going() !== void 0) turns.pop();
    },
    turns: () => [...turns]
  };
}

// src/turns/pi.mjs
function piTurns(newId) {
  const log = turnLog();
  let notTyped = [];
  let failed = false;
  const latest = () => log.turns().slice(-MAX_KEPT);
  const kinds = {
    input: ({ text, source }, { hasUI }) => {
      if (source !== "interactive" || !hasUI) notTyped.push(text);
    },
    before_agent_start: () => {
      failed = false;
      log.begin(newId());
    },
    message_start: ({ message }) => {
      if (message?.role !== "user") return;
      const text = textOf(message.content);
      const at = notTyped.indexOf(text);
      if (at !== -1) notTyped = notTyped.toSpliced(at, 1);
      log.given({ text, typed: at === -1 });
    },
    message_end: ({ message }) => {
      if (message?.role !== "assistant") return;
      failed = message.stopReason === "error";
      log.said(textOf(message.content));
    },
    agent_settled: ({ aborted }) => log.end(aborted === true || failed ? "cut" : "whole")
  };
  return {
    take: (name, event, pi) => {
      if (Object.hasOwn(kinds, name)) kinds[name](event, pi);
    },
    current: () => latest().at(-1)?.id,
    turns: latest
  };
}
function textOf(content) {
  if (!Array.isArray(content)) return typeof content === "string" ? content : "";
  return content.filter(({ type }) => type === "text").map(({ text }) => text).join("\n");
}

// plugins/pi/board-extension.mjs
var PI3 = HARNESS_ROWS.pi;
function boardExtension(pi) {
  const receivers = /* @__PURE__ */ new Set();
  let sessionEnded = false;
  let taken = NOTHING_SENT;
  const told = (ctx, { tell }) => {
    if (tell !== void 0) ctx.ui.notify(tell, "error");
  };
  const startReceiver = (ctx, args) => {
    const receiver = run("board-receive", ["--session", sessionOf(ctx), ...args], "");
    receivers.add(receiver.child);
    receiver.ended.then((ended) => {
      receivers.delete(receiver.child);
      const means = receiverEndMeans(ended, { sessionEnded });
      if (means.send !== void 0) {
        taken = afterWakeSent(taken, means.ids);
        pi.sendUserMessage(means.send, { deliverAs: "followUp" });
      }
      told(ctx, means);
    });
  };
  let reading = NOTHING_READ_YET;
  const readWhenAnswered = async (name, event, ctx) => {
    const step = afterRequestEvent(PI3, reading, { name, input: JSON.stringify(event) });
    reading = step.reading;
    if (step.read === void 0) return;
    const means = readEndMeans(await run("board-read", [], step.read).ended);
    if (means.answer !== void 0) reading = afterReadAnswered(reading, means.answer);
    told(ctx, means);
  };
  const kept = ({ state, keep }) => {
    taken = state;
    if (keep !== void 0) pi.appendEntry(KEPT_ENTRY, { takenBack: keep });
  };
  const recordState2 = async (name, event, ctx, args = []) => {
    const means = stateEndMeans(await run("board-state", ["--session", sessionOf(ctx), "--event", name, ...args], JSON.stringify(event)).ended);
    if (means.released !== void 0) kept(afterReleased(taken, means.released));
    told(ctx, means);
  };
  const turns = piTurns(randomUUID);
  const runTurnDoor = async (name, fields, ctx) => {
    const means = turnEndMeans(await run("board-turn", ["--event", name], JSON.stringify({ turns: turns.turns(), turn: turns.current(), ...fields })).ended);
    told(ctx, means);
    return means.context;
  };
  const tellPrompt = async (name, event, ctx) => {
    const begins = event.streamingBehavior === void 0;
    const content = await runTurnDoor(name, { prompt: begins ? event.prompt : event.text, begins }, ctx);
    if (content === void 0) return void 0;
    const message = { customType: "agent-board", content, display: false };
    if (begins) return { message };
    pi.sendMessage(message, { deliverAs: event.streamingBehavior });
    return void 0;
  };
  const stopReceivers = () => {
    sessionEnded = true;
    for (const child of receivers) stopAndLetGo(child);
  };
  const take = {
    "stop-receivers": stopReceivers,
    "start-receiver": (_name, _event, ctx, { args }) => startReceiver(ctx, args),
    read: (name, event, ctx) => readWhenAnswered(name, event, ctx),
    "record-state": (name, event, ctx, { args }) => recordState2(name, event, ctx, args),
    "tell-prompt": tellPrompt,
    "file-turn": async (name, _event, ctx) => {
      await runTurnDoor(name, {}, ctx);
    }
  };
  for (const name of PI_EVENTS) {
    pi.on(name, async (event, ctx) => {
      const after = afterPiEvent(taken, { name, event, pending: ctx.hasPendingMessages(), entries: () => ctx.sessionManager.getBranch() });
      kept(after);
      turns.take(name, event, ctx);
      let answer;
      for (const step of stepsOn(name, event, after)) {
        if (stepTaken(step, { sessionEnded })) answer = await take[step.step](name, event, ctx, step) ?? answer;
      }
      return answer;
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
function stopAndLetGo(child) {
  child.kill("SIGTERM");
  for (const stream of [child.stdin, child.stdout, child.stderr]) stream.destroy();
  child.unref();
}
export {
  boardExtension as default
};

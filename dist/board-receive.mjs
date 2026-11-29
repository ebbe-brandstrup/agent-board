#!/usr/bin/env node

// src/receiver/session-parent.mjs
var SESSION = process.ppid;
function sessionEnded() {
  return SESSION === 1 || process.ppid !== SESSION;
}

// src/forms.mjs
import { parseArgs } from "node:util";

// src/ids.mjs
import { randomBytes } from "node:crypto";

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

// src/ids.mjs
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
  #text;
  /** Not for callers: an id is made by `parse` or `fresh`. */
  constructor(construction, text2) {
    if (construction !== CONSTRUCTION) throw new BoardRefusal("bad-record", "a board id is made by BoardId.parse or BoardId.fresh");
    this.#text = text2;
    Object.freeze(this);
  }
  /**
   * @param {unknown} text
   * @returns {BoardId}
   * @throws {BoardRefusal} `bad-record` for anything but a canonical ULID
   */
  static parse(text2) {
    if (typeof text2 !== "string" || !BOARD_ID.test(text2)) throw new BoardRefusal("bad-record", `a message id is a ULID in capitals, not ${JSON.stringify(text2) ?? "nothing"}`);
    return new _BoardId(CONSTRUCTION, text2);
  }
  /** @returns {BoardId} an id for the current time and fresh random bytes */
  static fresh() {
    return new _BoardId(CONSTRUCTION, ulid(Date.now(), randomBytes(RANDOM_BYTES)));
  }
  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` or `fresh` */
  static isBoardId(value) {
    return typeof value === "object" && value !== null && #text in value;
  }
  /** @returns {string} the ULID */
  toString() {
    return this.#text;
  }
  /** @returns {string} the ULID, so a board id serialises as its text */
  toJSON() {
    return this.#text;
  }
  /** @param {unknown} other @returns {boolean} whether `other` is a board id with the same text */
  equals(other) {
    return _BoardId.isBoardId(other) && other.toString() === this.#text;
  }
  /**
   * @param {string} kind a fact's kind, lower-case letters
   * @returns {string} the id of the fact of that kind about this message, which `parseRecordId` reads back
   */
  factId(kind) {
    return `${this.#text}.${kind}`;
  }
};
function requireBoardId(value) {
  if (!BoardId.isBoardId(value)) throw new BoardRefusal("bad-record", "a board id value is needed");
  return value;
}
function parseRecordId(text2) {
  const match = typeof text2 === "string" ? RECORD_ID.exec(text2) : null;
  if (match === null) throw new BoardRefusal("bad-record", `a record id is a message id, or a message id and a fact's kind joined by ".", not ${JSON.stringify(text2)}`);
  const { message, fact } = match.groups;
  return Object.freeze({ message: BoardId.parse(message), ...fact === void 0 ? {} : { fact } });
}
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
  static parse(text2) {
    return new _MemberId(CONSTRUCTION2, segmentsOf(text2, "/"));
  }
  /**
   * @param {unknown} text a member id written as subject tokens, with `.` between its segments
   * @returns {MemberId}
   * @throws {BoardRefusal} `bad-member` for anything but such text
   */
  static fromSubjectTokens(text2) {
    return new _MemberId(CONSTRUCTION2, segmentsOf(text2, "."));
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
function segmentsOf(text2, separator) {
  if (typeof text2 !== "string") {
    throw new BoardRefusal("bad-member", `a member id is text, not ${describe(text2)}`);
  }
  const segments = text2.split(separator);
  const invalid = segments.find((segment) => !SEGMENT.test(segment));
  if (invalid !== void 0) {
    throw new BoardRefusal(
      "bad-member",
      `${JSON.stringify(text2)} is not a member id: each segment between "${separator}" must be one or more of A-Z, a-z, 0-9, "_" and "-"`
    );
  }
  if (segments.some((segment) => segment.length > MAX_SEGMENT_LENGTH)) {
    throw new BoardRefusal("bad-member", `${JSON.stringify(text2)} is not a member id: each segment is at most ${MAX_SEGMENT_LENGTH} characters`);
  }
  if (text2.length > MAX_MEMBER_ID_LENGTH) {
    throw new BoardRefusal("bad-member", `a member id is at most ${MAX_MEMBER_ID_LENGTH} characters, and ${JSON.stringify(text2)} is ${text2.length}`);
  }
  return segments;
}
function longestMemberId() {
  const segments = [];
  let length = -1;
  while (length + 1 + MAX_SEGMENT_LENGTH <= MAX_MEMBER_ID_LENGTH) {
    segments.push("a".repeat(MAX_SEGMENT_LENGTH));
    length += 1 + MAX_SEGMENT_LENGTH;
  }
  if (length < MAX_MEMBER_ID_LENGTH - 1) segments.push("a".repeat(MAX_MEMBER_ID_LENGTH - length - 1));
  return MemberId.parse(segments.join("/"));
}
function describe(value) {
  if (value === null) return "null";
  return Array.isArray(value) ? "an array" : typeof value;
}
function requireMemberId(value) {
  if (!MemberId.isMemberId(value)) throw new BoardRefusal("bad-member", `a member id value is needed, not ${describe(value)}`);
  return value;
}

// src/forms.mjs
var KINDS = {
  id: (text2) => MemberId.parse(text2),
  ms: wholeMilliseconds,
  msg: boardIdFromInvocation,
  text: (text2) => text2,
  name: nonEmptyText
};
var UNITS = /\[--(?<optionalName>[a-z-]+)(?: <(?<optionalKind>[a-z]+)>)?\]|--(?<requiredName>[a-z-]+) <(?<requiredKind>[a-z]+)>|<(?<positionalKind>[a-z]+)>/g;
function formOf(text2) {
  const units = [...text2.matchAll(UNITS)].map(({ groups }) => unitOf(groups));
  for (const kind of units.map((unit) => unit.kind).filter((kind2) => kind2 !== void 0 && !Object.hasOwn(KINDS, kind2))) {
    throw new Error(`the form ${JSON.stringify(text2)} names <${kind}>, which is no kind of value`);
  }
  return Object.freeze({
    options: units.filter((unit) => unit.name !== void 0),
    positionals: units.filter((unit) => unit.name === void 0).map((unit) => unit.kind)
  });
}
function argumentsFor(form, args) {
  const { values, positionals } = parsedArguments(form, args);
  refuseMissingOrExtra(form, values, positionals);
  const options = form.options.filter(({ name }) => values[name] !== void 0).map((option) => [camelCase(option.name), valueOf(option, values[option.name])]);
  const flagsLeftOut = form.options.filter(({ kind, name }) => kind === void 0 && values[name] === void 0).map(({ name }) => [camelCase(name), false]);
  const named = form.positionals.map((kind, index) => [kind, KINDS[kind](positionals[index])]);
  return Object.fromEntries([...options, ...flagsLeftOut, ...named]);
}
function unitOf({ optionalName, optionalKind, requiredName, requiredKind, positionalKind }) {
  if (requiredName !== void 0) return { name: requiredName, kind: requiredKind, required: true };
  if (optionalName !== void 0) return { name: optionalName, kind: optionalKind, required: false };
  return { kind: positionalKind };
}
function parsedArguments(form, args) {
  const options = Object.fromEntries(form.options.map(({ name, kind }) => [name, { type: kind === void 0 ? "boolean" : "string" }]));
  try {
    return parseArgs({ args, options, allowPositionals: true, strict: true });
  } catch (error) {
    throw new BoardRefusal("bad-invocation", error.message);
  }
}
function refuseMissingOrExtra(form, values, positionals) {
  const missing = form.options.filter(({ required, name }) => required && values[name] === void 0).map(({ name }) => `--${name}`);
  if (missing.length > 0) throw new BoardRefusal("bad-invocation", `needs ${missing.join(" and ")}`);
  if (positionals.length < form.positionals.length) {
    throw new BoardRefusal("bad-invocation", `needs ${form.positionals.slice(positionals.length).map((kind) => `<${kind}>`).join(" and ")}`);
  }
  if (positionals.length > form.positionals.length) {
    throw new BoardRefusal("bad-invocation", `does not take ${positionals.slice(form.positionals.length).map((value) => JSON.stringify(value)).join(", ")}`);
  }
}
function valueOf({ kind }, value) {
  return kind === void 0 ? value : KINDS[kind](value);
}
function wholeMilliseconds(text2) {
  if (!/^\d+$/.test(text2)) throw new BoardRefusal("bad-invocation", `milliseconds are a whole number, not ${JSON.stringify(text2)}`);
  return Number(text2);
}
function nonEmptyText(text2) {
  if (text2 === "") throw new BoardRefusal("bad-invocation", "a name is non-empty text");
  return text2;
}
function boardIdFromInvocation(text2) {
  try {
    return BoardId.parse(text2);
  } catch (error) {
    throw new BoardRefusal("bad-invocation", error.message);
  }
}
function camelCase(name) {
  return name.replace(/-([a-z])/g, (_, letter) => letter.toUpperCase());
}

// src/text-limit.mjs
var MAX_TEXT_BYTES = 1024 * 1024;
function requireWithinLimit(text2) {
  const bytes = Buffer.byteLength(text2, "utf8");
  if (bytes > MAX_TEXT_BYTES) {
    throw new BoardRefusal("too-large", `a message's text is at most ${MAX_TEXT_BYTES} bytes, and this one is ${bytes}`);
  }
  return text2;
}

// src/adapter.mjs
var PORT_OPERATIONS = Object.freeze(["post", "take", "nextUnread", "startRun", "recordHandOver", "markRead", "heartbeat", "facts", "present", "posts", "show", "armReceiver", "armedReceiver"]);
function asPort(implementation) {
  const missing = PORT_OPERATIONS.filter((name) => typeof implementation[name] !== "function");
  if (missing.length > 0) throw new TypeError(`a board port needs ${missing.join(", ")}`);
  return Object.freeze(Object.fromEntries(PORT_OPERATIONS.map((name) => [name, implementation[name]])));
}
async function postMessage(port, { from, to, text: text2, replyTo, requireListener }) {
  requireWithinLimit(text2);
  if (requireListener && !await port.present(to)) throw new BoardRefusal("no-listener", `${to} is not present to listen`);
  return port.post({ from, to, text: text2, replyTo });
}
async function listenOnce(port, member, wait) {
  const taken2 = await port.take(member, wait);
  if (taken2 === void 0) return { none: true };
  await taken2.ack();
  return taken2.message;
}

// src/subcommands.mjs
var DEFAULT_TTL_MS = 3e4;
var SUBCOMMANDS = Object.freeze({
  post: subcommand(
    "--from <id> --to <id> [--reply-to <msg>] [--require-listener] <text>",
    "Posts a message (a <text> of `-` reads it from standard input) and prints its id and thread once the board has stored it.",
    async ({ from, to, replyTo, requireListener, text: text2 }, io) => {
      const message = { from, to, replyTo, requireListener, text: text2 === "-" ? await io.readStdin() : text2 };
      return postMessage(await io.port(), message);
    }
  ),
  listen: subcommand(
    "--as <id> [--timeout <ms>]",
    'Waits for the next message to <id> and prints it, or { "none": true } at the timeout.',
    async ({ as, timeout }, io) => listenOnce(await io.port(), as, { timeout })
  ),
  read: subcommand(
    "<msg> --as <id>",
    "Records that the message <msg> is in the session of its recipient <id>; `queued` where the board has the request and records it once its forwarder takes it.",
    async ({ msg, as }, io) => {
      const { recorded } = await (await io.port()).markRead(msg, as);
      return recorded ? { read: msg } : { read: msg, queued: true };
    }
  ),
  heartbeat: subcommand(
    "--as <id> [--ttl <ms>]",
    "Marks <id> present for the time to live.",
    async ({ as, ttl = DEFAULT_TTL_MS }, io) => ({ present: true, ...await (await io.port()).heartbeat(as, ttl) })
  ),
  facts: subcommand(
    "<msg>",
    "Prints when the message <msg> was delivered, read and answered.",
    async ({ msg }, io) => (await io.port()).facts(msg)
  ),
  present: subcommand(
    "<id>",
    "Prints whether the member <id> is present.",
    async ({ id }, io) => ({ present: await (await io.port()).present(id) })
  ),
  posts: subcommand(
    "--as <id> --from <id>",
    "Prints the posts the member --from sent, when --as is granted to read them.",
    async ({ as, from }, io) => ({ posts: await (await io.port()).posts(as, from) })
  ),
  show: subcommand(
    "<msg> --as <id>",
    "Prints the message <msg> whole, when <id> is its recipient or may read its sender\u2019s posts.",
    async ({ msg, as }, io) => (await io.port()).show(as, msg)
  ),
  forward: subcommand(
    "[--watch <ms>]",
    "Runs the local board\u2019s forwarder, printing a line for each pass that changed something, until it is stopped with SIGTERM or SIGINT (local board only).",
    async ({ watch }, io) => {
      const { forward } = await io.board();
      if (forward === void 0) throw new BoardRefusal("not-supported", "the forwarder runs on the local board only");
      return forward({ watch, emit: io.emit, signal: io.stopSignal?.() });
    }
  )
});
function subcommand(form, does, run) {
  return Object.freeze({ arguments: form, does, form: formOf(form), run });
}

// src/command.mjs
var EXIT = Object.freeze({ success: 0, refusal: 1, badInvocation: 2 });
var Answer = class {
  /**
   * @param {unknown} value the one JSON value to print
   * @param {{ exitCode?: number, stderr?: string }} [how]
   */
  constructor(value, { exitCode = EXIT.success, stderr } = {}) {
    this.value = value;
    this.exitCode = exitCode;
    if (stderr !== void 0) this.stderr = stderr;
    Object.freeze(this);
  }
};
async function runSingleCommand(name, command, args, io, { forHarness = false } = {}) {
  if (args[0] === "--help") return { exitCode: EXIT.success, value: { usage: `${name} ${command.arguments}`, does: command.does } };
  const { reason, ...outcome } = await answer(name, command, args, io);
  if (!forHarness || reason === void 0) return outcome;
  return { exitCode: EXIT.refusal, value: outcome.value, stderr: `${reason}
` };
}
async function answer(label, { form, run }, args, io) {
  try {
    const result = await run(argumentsFor(form, args), io);
    if (!(result instanceof Answer)) return { exitCode: EXIT.success, value: result };
    return { exitCode: result.exitCode, value: result.value, ...result.stderr === void 0 ? {} : { stderr: result.stderr } };
  } catch (error) {
    return refused(asRefusal(error), label);
  }
}
function asRefusal(error) {
  return error instanceof BoardRefusal ? error : new BoardRefusal("board-failed", error?.message ?? String(error));
}
function refused({ code, message, details }, label) {
  const reason = `${label}: ${message}`;
  if (code === "bad-invocation") return { ...badInvocation(reason), reason };
  return { exitCode: EXIT.refusal, value: { refused: code, why: message, ...details }, reason };
}
function badInvocation(why) {
  return { exitCode: EXIT.badInvocation, value: { refused: "bad-invocation", why } };
}

// src/process-io.mjs
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { text } from "node:stream/consumers";

// src/config.mjs
import path from "node:path";

// src/shape.mjs
var TYPES = {
  text: { accepts: (value) => typeof value === "string" && value !== "", described: "non-empty text" },
  string: { accepts: (value) => typeof value === "string", described: "text" },
  list: { accepts: Array.isArray, described: "a list" },
  object: { accepts: isJsonObject, described: "a JSON object" },
  time: { accepts: isTime, described: "a UTC time as Date#toISOString writes it, with a four-digit year" }
};
var TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
function shaped(value, fields, refusal) {
  const refuse = refuserFor(refusal);
  if (!isJsonObject(value)) refuse("must be a JSON object");
  const present2 = Object.keys(value).filter((key) => value[key] !== void 0);
  const undeclared = present2.filter((key) => !Object.hasOwn(fields, key));
  if (undeclared.length > 0) refuse(`does not take ${undeclared.join(", ")}`);
  const declared = Object.entries(fields).map(([name, spec]) => ({ name, ...fieldSpec(spec) }));
  const missing = declared.filter(({ name, optional }) => !optional && !present2.includes(name));
  if (missing.length > 0) refuse(`needs ${missing.map(({ name }) => name).join(" and ")}`);
  const mistyped = declared.find(({ name, type }) => present2.includes(name) && !TYPES[type].accepts(value[name]));
  if (mistyped) refuse(`${mistyped.name} must be ${TYPES[mistyped.type].described}`);
  return Object.fromEntries(declared.filter(({ name }) => present2.includes(name)).map(({ name }) => [name, value[name]]));
}
function kinded(value, { key, kinds, absent }, refusal) {
  const refuse = refuserFor(refusal);
  if (!isJsonObject(value)) refuse("must be a JSON object");
  const { [key]: named, ...fields } = value;
  const kind = named === void 0 ? absent : named;
  if (typeof kind !== "string" || !Object.hasOwn(kinds, kind)) {
    refuse(`names the ${key} ${JSON.stringify(kind) ?? "nothing"}; the ${key}s are ${Object.keys(kinds).join(", ")}`);
  }
  return { [key]: kind, ...shaped(fields, kinds[kind], refusal) };
}
function fieldSpec(spec) {
  const optional = spec.endsWith("?");
  return { type: optional ? spec.slice(0, -1) : spec, optional };
}
function refuserFor({ code, what }) {
  return (why) => {
    throw new BoardRefusal(code, `${what} ${why}`);
  };
}
function isTime(value) {
  return typeof value === "string" && TIME.test(value) && new Date(value).toISOString() === value;
}
function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// src/config.mjs
var ADAPTERS = {
  local: { folder: "text?" },
  nats: { server: "text", issuer: "text", ca: "text?" }
};
var REFUSAL = { code: "bad-config", what: "the board configuration" };
var PLATFORMS = {
  win32: {
    paths: path.win32,
    /** A drive or UNC root: `path.win32.isAbsolute` also accepts `/board` and `\board`, which name a folder on whichever drive is current. */
    isAbsolute: (value) => /^([A-Za-z]:[\\/]|[\\/]{2})/.test(value),
    config: ["APPDATA", ["AppData", "Roaming"]],
    state: ["LOCALAPPDATA", ["AppData", "Local"]]
  },
  other: {
    paths: path.posix,
    isAbsolute: (value) => path.posix.isAbsolute(value),
    config: ["XDG_CONFIG_HOME", [".config"]],
    state: ["XDG_STATE_HOME", [".local", "state"]]
  }
};
function readConfig({ env, platform, readFile: readFile2, homedir: homedir2 }) {
  const folders = userFolders(env, PLATFORMS[platform === "win32" ? "win32" : "other"], homedir2);
  const location = env.BOARD_CONFIG ? { path: env.BOARD_CONFIG, mayBeAbsent: false } : { path: folders.config, mayBeAbsent: true };
  const configured = kinded(loadFile(readFile2, location), { key: "adapter", kinds: ADAPTERS, absent: "local" }, REFUSAL);
  const board = configured.adapter === "local" ? { ...configured, folder: localFolder(configured.folder, folders) } : configured;
  return Object.freeze(board);
}
function userFolders(env, platform, homedir2) {
  const folder = ([variable, underHome]) => {
    const named = env[variable];
    return named && platform.isAbsolute(named) ? named : platform.paths.join(homedir2, ...underHome);
  };
  return {
    isAbsolute: platform.isAbsolute,
    config: platform.paths.join(folder(platform.config), "board", "config.json"),
    defaultFolder: platform.paths.join(folder(platform.state), "board")
  };
}
function loadFile(readFile2, { path: location, mayBeAbsent }) {
  let text2;
  try {
    text2 = String(readFile2(location, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT" && mayBeAbsent) return {};
    throw new BoardRefusal("bad-config", `the board configuration ${location} cannot be read: ${error?.message ?? error}`);
  }
  try {
    return JSON.parse(text2);
  } catch (error) {
    throw new BoardRefusal("bad-config", `the board configuration ${location} is not JSON: ${error.message}`);
  }
}
function localFolder(folder, { isAbsolute, defaultFolder }) {
  if (folder === void 0) return defaultFolder;
  if (!isAbsolute(folder)) {
    throw new BoardRefusal("bad-config", `the local board's folder must be an absolute path, not ${JSON.stringify(folder)}`);
  }
  return folder;
}

// src/local/adapter.mjs
import { stat } from "node:fs/promises";
import path8 from "node:path";
import { setTimeout as sleep2 } from "node:timers/promises";

// src/grants.mjs
var TABLE = { members: "object" };
var GRANT_LISTS = { address: "mayAddress", read: "mayRead" };
var ENTRY = { ...Object.fromEntries(Object.keys(GRANT_LISTS).map((list) => [list, "list?"])), user: "text?" };
function grantsFrom(table) {
  const { members } = shaped(table, TABLE, { code: "bad-grants", what: "a grants table" });
  const entries = Object.entries(members);
  const defined = new Set(entries.map(([id]) => parsedMemberText(id)));
  return new Map(entries.map(([id, entry]) => [parsedMemberText(id), permissionsFromEntry(id, entry, defined)]));
}
function mayPost(grants, from, to) {
  const target = requireMemberId(to).toString();
  return permissionsOfMember(grants, from)?.mayAddress.has(target) ?? false;
}
function mayRead(grants, reader, whose) {
  const target = requireMemberId(whose);
  const permissions = permissionsOfMember(grants, reader);
  if (permissions === void 0) return false;
  return target.equals(reader) || permissions.mayRead.has(target.toString());
}
function refuseUnlessDefined(grants, member) {
  if (permissionsOfMember(grants, member) === void 0) throw new BoardRefusal("not-granted", `${member} is not a member the grants define`);
}
function userOf(grants, member) {
  return permissionsOfMember(grants, member)?.user;
}
function permissionsOfMember(grants, member) {
  return grants.get(requireMemberId(member).toString());
}
function permissionsFromEntry(id, entry, defined) {
  const lists = shaped(entry, ENTRY, { code: "bad-grants", what: `the grants of ${id}` });
  const permissions = Object.entries(GRANT_LISTS).map(([list, permission]) => [permission, grantedSet(id, list, lists[list] ?? [], defined)]);
  return Object.fromEntries(lists.user === void 0 ? permissions : [...permissions, ["user", lists.user]]);
}
function grantedSet(id, list, granted, defined) {
  const members = granted.map(parsedMemberText);
  const undefinedMember = members.find((member) => !defined.has(member));
  if (undefinedMember !== void 0) {
    throw new BoardRefusal("bad-grants", `the ${list} grants of ${id} name ${undefinedMember}, which the table does not define`);
  }
  return new Set(members);
}
function parsedMemberText(text2) {
  try {
    return MemberId.parse(text2).toString();
  } catch (error) {
    throw new BoardRefusal("bad-grants", `the grants table names an invalid member id: ${error.message}`);
  }
}
function grantsFromTables(tables) {
  const merged = /* @__PURE__ */ new Map();
  for (const table of tables) {
    const { members } = shaped(table, TABLE, { code: "bad-grants", what: "a grants table" });
    for (const [id, entry] of Object.entries(members)) merged.set(id, unitedEntry(id, merged.get(id), shaped(entry, ENTRY, { code: "bad-grants", what: `the grants of ${id}` })));
  }
  return grantsFrom({ members: Object.fromEntries(merged) });
}
function unitedEntry(id, earlier = {}, later) {
  const lists = Object.keys(GRANT_LISTS).map((list) => [list, [.../* @__PURE__ */ new Set([...earlier[list] ?? [], ...later[list] ?? []])]]);
  return Object.fromEntries([...lists, ["user", unitedUser(id, earlier.user, later.user)]]);
}
function unitedUser(id, earlier, later) {
  if (earlier !== void 0 && later !== void 0 && earlier !== later) {
    throw new BoardRefusal("bad-grants", `the grants tables name ${id} the user ${JSON.stringify(earlier)} and the user ${JSON.stringify(later)}`);
  }
  return earlier ?? later;
}
function mayShow(grants, reader, message) {
  if (permissionsOfMember(grants, reader) === void 0) return false;
  return requireMemberId(message.to).equals(reader) || mayRead(grants, reader, message.from);
}

// src/session-id.mjs
var SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
var CONSTRUCTION3 = /* @__PURE__ */ Symbol("SessionId construction");
var SessionId = class _SessionId {
  #text;
  /** Not for callers: a session id is made by `parse`. */
  constructor(construction, text2) {
    if (construction !== CONSTRUCTION3) throw new BoardRefusal("bad-invocation", "a session id is made by SessionId.parse");
    this.#text = text2;
    Object.freeze(this);
  }
  /**
   * @param {unknown} text
   * @returns {SessionId}
   * @throws {BoardRefusal} `bad-invocation` for anything outside the grammar
   */
  static parse(text2) {
    if (typeof text2 !== "string" || !SESSION_ID.test(text2)) {
      throw new BoardRefusal("bad-invocation", `a session id is a letter or digit, then letters, digits, "_" and "-", at most 128 in all, not ${JSON.stringify(text2) ?? "nothing"}`);
    }
    return new _SessionId(CONSTRUCTION3, text2);
  }
  /** @param {unknown} value @returns {boolean} whether `value` was made by `parse` */
  static isSessionId(value) {
    return typeof value === "object" && value !== null && #text in value;
  }
  toString() {
    return this.#text;
  }
  toJSON() {
    return this.#text;
  }
  /** @param {unknown} other @returns {boolean} whether `other` is a session id with the same text */
  equals(other) {
    return _SessionId.isSessionId(other) && other.toString() === this.#text;
  }
};
function requireSessionId(value) {
  if (!SessionId.isSessionId(value)) throw new BoardRefusal("bad-record", "a session id value is needed");
  return value;
}

// src/local/armed-receiver.mjs
var ARMED = { receiver: "text" };
var REFUSAL2 = { code: "bad-record", what: "a member's armed receiver" };
function serialiseArmedReceiver(receiver) {
  return JSON.stringify({ receiver: receiver.toString() });
}
function parseArmedReceiver(text2) {
  let plain;
  try {
    plain = JSON.parse(text2);
  } catch (error) {
    throw new BoardRefusal("bad-record", `a member's armed receiver is JSON: ${error.message}`);
  }
  return BoardId.parse(shaped(plain, ARMED, REFUSAL2).receiver);
}

// src/local/board-folder.mjs
import path2 from "node:path";
var OUTBOX = ".outbox";
var STATE = ".state";
function boardFolder(root) {
  const memberFolder = (member, ...names) => path2.join(root, "members", ...member.toPath(), ...names);
  return Object.freeze({
    root,
    record: path2.join(root, "record.sqlite"),
    grants: path2.join(root, "grants"),
    members: path2.join(root, "members"),
    forwarders: path2.join(root, "forwarders"),
    outbox: (member) => memberFolder(member, OUTBOX),
    state: (member) => memberFolder(member, STATE),
    heartbeat: (member) => memberFolder(member, STATE, "heartbeat.json"),
    receiver: (member) => memberFolder(member, STATE, "receiver.json"),
    handOvers: (member) => memberFolder(member, STATE, "hand-overs")
  });
}
function modeOf(parts) {
  const sharedMembersFolder = parts[0] === "members" && !parts.some((part) => part.startsWith("."));
  return sharedMembersFolder ? 1023 : 493;
}

// src/local/files.mjs
import { randomBytes as randomBytes2 } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import path3 from "node:path";
var STALE_TEMPORARY_MS = 6e4;
var TEMPORARY = /^\..+\.(?<time>\d+)-[0-9a-f]+\.tmp$/;
function temporaryNameFor(name, now) {
  return `.${name}.${now}-${randomBytes2(6).toString("hex")}.tmp`;
}
function isStaleTemporary(name, now) {
  const time = TEMPORARY.exec(name)?.groups.time;
  return time !== void 0 && now - Number(time) > STALE_TEMPORARY_MS;
}
async function clearStaleTemporaries(folders, now) {
  for (const folder of folders) {
    const names = await ifPresent(() => readdir(folder), []);
    for (const name of names.filter((each) => isStaleTemporary(each, now))) await removeIfPresent(path3.join(folder, name));
  }
}
async function writeAtomically(file, text2) {
  const temporary = path3.join(path3.dirname(file), temporaryNameFor(path3.basename(file), Date.now()));
  await writeSynced(temporary, text2);
  await rename(temporary, file);
}
async function writeSynced(file, text2) {
  const handle = await open(file, "wx");
  try {
    await handle.writeFile(text2);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function textIfPresent(file) {
  return ifPresent(() => readFile(file, "utf8"), void 0);
}
var UNREADABLE_CODES = /* @__PURE__ */ new Set(["EACCES", "EPERM", "ELOOP", "EMLINK"]);
async function takeMembersFile(file, { owner, maxBytes, body }) {
  const handle = await unlessUnreadable(() => ifPresent(() => open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK), void 0), UNTAKEN);
  if (handle === void 0) return void 0;
  if (handle === UNTAKEN) return { unreadable: "it is not a regular file its member owns and the board can read" };
  try {
    const status = await handle.stat();
    if (!status.isFile()) return { unreadable: "it is not a regular file" };
    if (status.uid !== owner) return { unreadable: "its file is owned by another user than the folder it is in" };
    if (status.size > maxBytes) return { unreadable: `its file is ${status.size} bytes, more than any request holds` };
    return body ? { text: await handle.readFile("utf8") } : {};
  } finally {
    await handle.close();
  }
}
var UNTAKEN = /* @__PURE__ */ Symbol("a file that cannot be taken");
async function unlessUnreadable(read, unreadable) {
  try {
    return await read();
  } catch (error) {
    if (UNREADABLE_CODES.has(error?.code)) return unreadable;
    throw error;
  }
}
async function entriesIn(folder) {
  const entries = await ifPresent(() => readdir(folder, { withFileTypes: true }), []);
  return entries.filter(({ name }) => !name.endsWith(".tmp"));
}
async function jsonNamesIn(folder) {
  return (await entriesIn(folder)).filter((entry) => entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith(".")).map(({ name }) => name).sort();
}
async function removeIfPresent(file) {
  await rm(file, { force: true });
}
async function ifPresent(read, absent) {
  try {
    return await read();
  } catch (error) {
    if (error?.code === "ENOENT") return absent;
    throw error;
  }
}
async function makeBoardFolder(root, folder) {
  await mkdir(path3.dirname(root), { recursive: true });
  const parts = path3.relative(root, folder).split(path3.sep).filter(Boolean);
  for (let depth = 0; depth <= parts.length; depth += 1) await makeOneFolder(path3.join(root, ...parts.slice(0, depth)), modeOf(parts.slice(0, depth)));
}
async function writeInBoard(root, file, text2) {
  await makeBoardFolder(root, path3.dirname(file));
  await writeAtomically(file, text2);
}
async function makeOneFolder(folder, mode) {
  try {
    await mkdir(folder);
  } catch (error) {
    if (error?.code === "EEXIST") return;
    throw error;
  }
  await chmod(folder, mode);
}

// src/local/folder-owner.mjs
function membersFolderRefusal({ grants, userIds, member, uid, what }) {
  if (grants instanceof BoardRefusal) return grants;
  const user = userOf(grants, member);
  if (user === void 0) return void 0;
  if (!userIds.has(user)) return new BoardRefusal("bad-grants", `the grants name the user ${JSON.stringify(user)} for ${member}, and no such user was found`);
  if (userIds.get(user) !== uid) return new BoardRefusal("not-granted", `${what} of ${member} is owned by the user with id ${uid}, not by ${JSON.stringify(user)}, whom the grants name for it`);
  return void 0;
}

// src/records.mjs
var FACT_KINDS = Object.freeze(["delivered", "read", "answered"]);
var RECORDS = {
  post: { id: "text", from: "text", to: "text", text: "string", thread: "text", at: "time", replyTo: "text?" },
  fact: { id: "text", fact: "text", about: "text", by: "text", at: "time" }
};
var MEMBER_FIELDS = ["from", "to", "by"];
var BOARD_ID_FIELDS = ["id", "thread", "replyTo", "about"];
var REFUSAL3 = { code: "bad-record", what: "a record" };
function newPost({ id, from, to, text: text2, replyTo, at, threadOf }) {
  const post2 = { kind: "post", id: boardIdAsText(id), from: memberIdAsText(from), to: memberIdAsText(to), text: text2, replyTo: replyTo === void 0 ? void 0 : boardIdAsText(replyTo), at };
  refuseMalformedBeforeParentLookup(post2);
  const thread = replyTo === void 0 ? id : parentThread(replyTo, threadOf);
  return checkedRecord({ ...post2, thread: boardIdAsText(thread) });
}
function newFact({ fact, about, by, at }) {
  const subject = requireBoardId(about);
  return checkedRecord({ kind: "fact", id: typeof fact === "string" ? subject.factId(fact) : void 0, fact, about: subject.toString(), by: memberIdAsText(by), at });
}
function facts(records, id) {
  const times = {};
  for (const record of records) {
    const kind = factKindAbout(record, id);
    if (kind !== void 0 && isEarlier(record.at, times[kind])) times[kind] = record.at;
  }
  return times;
}
function isEarlier(time, than) {
  return than === void 0 || time < than;
}
function factKindAbout(record, id) {
  if (record.kind === "fact" && record.about.equals(id)) return record.fact;
  if (record.kind === "post" && record.replyTo?.equals(id)) return "answered";
  return void 0;
}
function serialiseRecord(record) {
  return JSON.stringify(record);
}
function parseRecord(line) {
  let plain;
  try {
    plain = JSON.parse(line);
  } catch (error) {
    throw new BoardRefusal("bad-record", `a record is one line of JSON: ${error.message}`);
  }
  return recordFromJson(plain);
}
function recordFromJson(plain) {
  return checkedRecord(plain);
}
function checkedRecord(plain) {
  const fields = kinded(plain, { key: "kind", kinds: RECORDS }, REFUSAL3);
  if (fields.kind === "fact" && !FACT_KINDS.includes(fields.fact)) {
    throw new BoardRefusal("bad-fact", `a fact is ${FACT_KINDS.join(", ")}, not ${JSON.stringify(fields.fact)}`);
  }
  for (const name of MEMBER_FIELDS.filter((field) => field in fields)) fields[name] = MemberId.parse(fields[name]);
  for (const name of BOARD_ID_FIELDS.filter((field) => field in fields && !(fields.kind === "fact" && field === "id"))) fields[name] = BoardId.parse(fields[name]);
  if (fields.kind === "fact" && fields.id !== fields.about.factId(fields.fact)) {
    throw new BoardRefusal("bad-record", `a fact's id is its message's id and its kind, ${fields.about.factId(fields.fact)}, not ${JSON.stringify(fields.id)}`);
  }
  return Object.freeze(fields);
}
function parentThread(replyTo, threadOf) {
  const thread = threadOf(replyTo);
  if (thread === void 0) {
    throw new BoardRefusal("unknown-parent", `the post ${JSON.stringify(replyTo)} this replies to is not on the board`);
  }
  return thread;
}
function refuseMalformedBeforeParentLookup(post2) {
  checkedRecord({ ...post2, thread: post2.id });
}
function boardIdAsText(value) {
  return requireBoardId(value).toString();
}
function memberIdAsText(value) {
  return requireMemberId(value).toString();
}

// src/local/requests.mjs
var REQUESTS = {
  post: { to: "text", text: "string", replyTo: "text?" },
  read: {},
  acknowledge: {}
};
var REFUSAL4 = { code: "bad-record", what: "an outbox request" };
var MAX_REQUEST_BYTES = Buffer.byteLength(serialiseRequest(postRequest({ to: longestMemberId(), text: "", replyTo: BoardId.fresh() }))) + 6 * MAX_TEXT_BYTES;
var ASKS = Object.freeze({ post: void 0, read: "read", acknowledge: "acknowledged" });
var FILE = ".json";
function postRequest({ to, text: text2, replyTo }) {
  return checkedRequest({ kind: "post", to: requireMemberId(to).toString(), text: text2, replyTo: replyTo === void 0 ? void 0 : requireBoardId(replyTo).toString() });
}
function readRequest() {
  return checkedRequest({ kind: "read" });
}
function acknowledgeRequest() {
  return checkedRequest({ kind: "acknowledge" });
}
function serialiseRequest(request) {
  return JSON.stringify(request);
}
function parseRequest(text2) {
  try {
    return checkedRequest(JSON.parse(text2));
  } catch (error) {
    const code = error instanceof SyntaxError ? "bad-record" : error?.code;
    if (!(error instanceof SyntaxError || error instanceof BoardRefusal)) throw error;
    throw new BoardRefusal(code, `an outbox request ${FILE_REFUSALS[code] ?? FILE_REFUSALS["bad-record"]}`);
  }
}
var FILE_REFUSALS = {
  "bad-record": "is one JSON object of a known kind with exactly its fields, and this file is not",
  "bad-member": "names a recipient that is not a member id",
  "too-large": "holds a text over the limit"
};
function checkedRequest(plain) {
  const fields = kinded(plain, { key: "kind", kinds: REQUESTS }, REFUSAL4);
  if (fields.kind === "post") {
    fields.to = MemberId.parse(fields.to);
    if (fields.replyTo !== void 0) fields.replyTo = BoardId.parse(fields.replyTo);
    requireWithinLimit(fields.text);
  }
  return Object.freeze(fields);
}
function requestFileName({ message, fact, attempt }) {
  const name = fact === void 0 ? requireBoardId(message).toString() : `${requireBoardId(message).factId(fact)}.${requireBoardId(attempt)}`;
  return `${name}${FILE}`;
}
function parseRequestFileName(name) {
  const parts = typeof name === "string" && name.endsWith(FILE) ? name.slice(0, -FILE.length).split(".") : [];
  if (parts.length === 1) return Object.freeze({ message: BoardId.parse(parts[0]) });
  if (parts.length === 3) {
    const { message, fact } = parseRecordId(`${parts[0]}.${parts[1]}`);
    return Object.freeze({ message, fact, attempt: BoardId.parse(parts[2]) });
  }
  throw new BoardRefusal("bad-record", `an outbox file is named <message id>.json for a post, or <message id>.<fact>.<attempt id>.json, not ${JSON.stringify(name)}`);
}

// src/local/forwarder.mjs
var KINDS2 = {
  post: { name: "post", bodied: true, asks: ASKS.post, settledBy: { member: "from", holds: (view) => view.facts.delivered !== void 0 }, decide: decidePost, awaited: true },
  read: { name: "read", bodied: false, asks: ASKS.read, settledBy: { member: "to", holds: (view) => view.facts.read !== void 0 }, decide: decideRead, awaited: true },
  acknowledge: { name: "acknowledge", bodied: false, asks: ASKS.acknowledge, settledBy: { member: "to", holds: (view) => view.acknowledged === true }, decide: decideAcknowledgement, awaited: false }
};
function isSettled(view, owner, asked) {
  const rule = kindAsking(asked.fact)?.settledBy;
  return rule !== void 0 && view.post?.[rule.member].equals(owner) === true && rule.holds(view);
}
function decideRequest({ record, grants, userIds, entry, now }) {
  if (isDecided(record, entry)) return { outcome: "settled" };
  let kind;
  try {
    const asked = parseRequestFileName(entry.name);
    kind = kindNamed(asked, entry.name);
    const request = requestIn(entry, kind);
    const outsider = membersFolderRefusal({ grants, userIds, member: entry.owner, uid: entry.uid, what: "the outbox" });
    if (outsider !== void 0) throw outsider;
    return kind.decide({ record, grants, owner: entry.owner, id: asked.message, request, now });
  } catch (error) {
    if (!(error instanceof BoardRefusal)) throw error;
    if (kind?.awaited === false) return { outcome: "deferred" };
    return { outcome: "refused", owner: entry.owner, name: entry.name, refusal: error };
  }
}
function namesToDecide({ grants, userIds, owner, uid, names }) {
  if (membersFolderRefusal({ grants, userIds, member: owner, uid, what: "the outbox" }) === void 0) return names;
  return names.filter((name) => kindAsking(requestOrUndefined(name)?.fact)?.awaited !== false);
}
function whatToTake({ record, grants, userIds, entry, now }) {
  const kind = kindAsking(requestOrUndefined(entry.name)?.fact);
  if (kind?.bodied) return "text";
  if (kind !== void 0 && decideRequest({ record, grants, userIds, entry, now }).outcome === "deferred") return "nothing";
  return "file";
}
function refuseUnlessRecipient(post2, reader, id) {
  if (post2 === void 0) throw new BoardRefusal("unknown-message", `the board holds no message ${id}`);
  if (!post2.to.equals(reader)) throw new BoardRefusal("not-granted", `${id} is not a message the board delivered to ${reader}`);
}
function isDecided(record, { owner, name }) {
  if (record.refusal(owner, name) !== void 0) return true;
  const asked = requestOrUndefined(name);
  if (asked === void 0) return false;
  const addressed = record.addressed(asked.message);
  return isSettled({ post: addressed, facts: record.facts(asked.message), acknowledged: addressed?.acknowledged }, owner, asked);
}
function kindNamed(asked, name) {
  const kind = kindAsking(asked.fact);
  if (kind === void 0) throw new BoardRefusal("bad-record", `no request asks the board to hold ${JSON.stringify(asked.fact)}, as ${name} says`);
  return kind;
}
function requestIn(entry, kind) {
  if (entry.unreadable !== void 0) throw new BoardRefusal("bad-record", `the request ${entry.name} holds nothing the board can read: ${entry.unreadable}`);
  if (!kind.bodied) return Object.freeze({ kind: kind.name });
  const request = parseRequest(entry.text);
  if (KINDS2[request.kind] !== kind) {
    throw new BoardRefusal("bad-record", `a ${request.kind} request is named for ${kind.asks === void 0 ? "its post's id" : `its message, ${KINDS2[request.kind].asks} and an attempt`}, not ${entry.name}`);
  }
  return request;
}
function kindAsking(asks) {
  return Object.values(KINDS2).find((kind) => kind.asks === asks);
}
function decidePost({ record, grants, owner, id, request, now }) {
  if (!mayPost(grants, owner, request.to)) throw new BoardRefusal("not-granted", `${owner} may not post to ${request.to}`);
  const recorded = record.post(id);
  if (recorded !== void 0 && !recorded.from.equals(owner)) throw new BoardRefusal("bad-record", `the id ${id} is already the id of a post from ${recorded.from}`);
  const threadOf = (parent) => record.post(parent)?.thread;
  const post2 = newPost({ id, from: owner, to: request.to, text: request.text, replyTo: request.replyTo, at: now, threadOf });
  return { outcome: "recorded", records: [post2, newFact({ fact: "delivered", about: id, by: owner, at: now })] };
}
function decideRead({ record, owner, id, now }) {
  refuseUnlessRecipient(record.addressed(id), owner, id);
  return { outcome: "recorded", records: [newFact({ fact: "read", about: id, by: owner, at: now })] };
}
function decideAcknowledgement({ record, owner, id }) {
  refuseUnlessRecipient(record.addressed(id), owner, id);
  return { outcome: "acknowledged", id };
}
function requestOrUndefined(name) {
  try {
    return parseRequestFileName(name);
  } catch (error) {
    if (error instanceof BoardRefusal) return void 0;
    throw error;
  }
}

// src/local/forwarder-record.mjs
import path4 from "node:path";
var LIVENESS_FLOOR_MS = 2e3;
var RENEWALS_PER_SPAN = 4;
var RECORD = { holder: "text", until: "time" };
var REFUSAL5 = { code: "bad-record", what: "a forwarder's record" };
function forwarderRecord(holder, now, watch = 0) {
  return Object.freeze({ holder, until: new Date(now + livenessSpan(watch)).toISOString() });
}
function serialiseForwarderRecord(record) {
  return JSON.stringify(record);
}
function parseForwarderRecord(text2) {
  let plain;
  try {
    plain = JSON.parse(text2);
  } catch (error) {
    throw new BoardRefusal("bad-record", `a forwarder's record is JSON: ${error.message}`);
  }
  return Object.freeze(shaped(plain, RECORD, REFUSAL5));
}
function isLive(record, now) {
  return record !== void 0 && Date.parse(record.until) > now;
}
async function readForwarderRecords(folder) {
  const records = await Promise.all((await jsonNamesIn(folder)).map((name) => recordIn(path4.join(folder, name))));
  return records.filter((record) => record !== void 0);
}
function hasLiveForwarder(records, now) {
  return records.some((record) => isLive(record, now));
}
async function takeForwarderRecord(folder, record, now) {
  const found = await readForwarderRecords(folder);
  if (hasLiveForwarder(found, now)) throw new BoardRefusal("forwarder-running", `a forwarder already runs for this board; its record in ${folder} is live`);
  for (const { holder } of found) await removeIfPresent(fileOf(folder, holder));
  await writeInBoard(path4.dirname(folder), fileOf(folder, record.holder), serialiseForwarderRecord(record));
}
async function renewForwarderRecord(folder, holder, watch, clock) {
  await writeInBoard(path4.dirname(folder), fileOf(folder, holder), serialiseForwarderRecord(forwarderRecord(holder, clock(), watch)));
}
function keepForwarderRecord(folder, holder, watch, clock) {
  let failed;
  let renewing = Promise.resolve();
  const timer = setInterval(() => {
    renewing = renewing.then(() => renewForwarderRecord(folder, holder, watch, clock)).catch((error) => {
      failed ??= error;
    });
  }, Math.floor(livenessSpan(watch) / RENEWALS_PER_SPAN));
  return {
    failure: () => failed,
    stop: async () => {
      clearInterval(timer);
      await renewing;
    }
  };
}
async function releaseForwarderRecord(folder, holder) {
  await removeIfPresent(fileOf(folder, holder));
}
function livenessSpan(watch = 0) {
  return Math.max(LIVENESS_FLOOR_MS, 3 * watch);
}
function fileOf(folder, holder) {
  return path4.join(folder, `${holder}.json`);
}
async function recordIn(file) {
  const text2 = await textIfPresent(file);
  if (text2 === void 0) return void 0;
  try {
    return parseForwarderRecord(text2);
  } catch (error) {
    if (error instanceof BoardRefusal) return void 0;
    throw error;
  }
}

// src/local/grants-folder.mjs
import path5 from "node:path";
async function readGrants(folder) {
  const names = await jsonNamesIn(folder);
  const texts = await Promise.all(names.map(async (name) => [name, await textIfPresent(path5.join(folder, name))]));
  return grantsFromTables(texts.filter(([, text2]) => text2 !== void 0).map(([name, text2]) => tableOf(name, text2)));
}
function tableOf(name, text2) {
  try {
    return JSON.parse(text2);
  } catch (error) {
    throw new BoardRefusal("bad-grants", `the grants table ${name} is not JSON: ${error.message}`);
  }
}

// src/local/hand-overs.mjs
import { access, open as open2, readdir as readdir2 } from "node:fs/promises";
import path6 from "node:path";
async function recordHandOver({ root, folder }, session, id) {
  await makeBoardFolder(root, folder);
  try {
    await (await open2(recordOf(folder, session, id), "wx")).close();
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}
async function isHandedTo(folder, session, id) {
  try {
    await access(recordOf(folder, session, id));
    return true;
  } catch (error) {
    if (error?.code === "ENOENT") return false;
    throw error;
  }
}
async function startRun(folder, session) {
  for (const record of await recordsIn(folder)) if (record.session === session.toString()) await removeIfPresent(path6.join(folder, record.name));
}
async function messagesHandedOver(folder) {
  return [...new Set((await recordsIn(folder)).map(({ message }) => message))];
}
async function removeHandOversOfRead(folder, read) {
  const messages = new Set(read.map(String));
  for (const record of await recordsIn(folder)) if (messages.has(record.message)) await removeIfPresent(path6.join(folder, record.name));
}
function recordOf(folder, session, id) {
  return path6.join(folder, `${id}.${session}`);
}
async function recordsIn(folder) {
  const entries = await readdir2(folder, { withFileTypes: true }).catch((error) => {
    if (error?.code === "ENOENT") return [];
    throw error;
  });
  return entries.filter((entry) => entry.isFile()).map(({ name }) => recordNamed(name)).filter(Boolean);
}
function recordNamed(name) {
  const [message, session, ...rest] = name.split(".");
  if (rest.length > 0 || !parses(BoardId, message) || !parses(SessionId, session)) return void 0;
  return { name, message, session };
}
function parses(type, text2) {
  try {
    type.parse(text2);
    return true;
  } catch (error) {
    if (error instanceof BoardRefusal) return false;
    throw error;
  }
}

// src/local/heartbeat.mjs
var HEARTBEAT = { until: "time" };
var REFUSAL6 = { code: "bad-record", what: "a heartbeat" };
function heartbeatFor(now, ttl) {
  return Object.freeze({ until: new Date(now + ttl).toISOString() });
}
function serialiseHeartbeat(heartbeat2) {
  return JSON.stringify(heartbeat2);
}
function parseHeartbeat(text2) {
  let plain;
  try {
    plain = JSON.parse(text2);
  } catch (error) {
    throw new BoardRefusal("bad-record", `a heartbeat is JSON: ${error.message}`);
  }
  return Object.freeze(shaped(plain, HEARTBEAT, REFUSAL6));
}
function isPresent(heartbeat2, now) {
  return heartbeat2 !== void 0 && Date.parse(heartbeat2.until) > now;
}

// src/local/os-users.mjs
import { execFileSync } from "node:child_process";
import { userInfo } from "node:os";
function userIdsOf(names) {
  return userIdCache()(names);
}
function userIdCache(lookUp = userIdOf) {
  const known = /* @__PURE__ */ new Map();
  return (names) => {
    const asked = [...new Set(names)];
    for (const name of asked) if (!known.has(name)) known.set(name, lookUp(name));
    return new Map(asked.filter((name) => known.get(name) !== void 0).map((name) => [name, known.get(name)]));
  };
}
function userIdOf(name) {
  const running = userInfo();
  return running.username === name ? running.uid : idOfNamedUser(name);
}
function idOfNamedUser(name) {
  try {
    const written = execFileSync("id", ["-u", "--", name], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    return /^\d+$/.test(written) ? Number(written) : void 0;
  } catch {
    return void 0;
  }
}

// src/local/outbox.mjs
import { opendir, rename as rename2, rm as rm2 } from "node:fs/promises";
import path7 from "node:path";
var MAX_OUTBOX_ENTRIES = 128;
var MAX_SERVED_OUTBOX_ENTRIES = 2 * MAX_OUTBOX_ENTRIES;
async function readOutbox(outbox, { openFolder = opendir } = {}) {
  const { count, requests } = await countedEntries(outbox, MAX_SERVED_OUTBOX_ENTRIES + 1, openFolder);
  if (count > MAX_SERVED_OUTBOX_ENTRIES) return { names: [], overfull: true };
  return { names: requests.sort(), overfull: false };
}
async function writeIntoOutbox({ root, outbox, name, text: text2, member }, { openFolder = opendir } = {}) {
  await makeBoardFolder(root, outbox);
  const temporary = path7.join(outbox, temporaryNameFor(name, Date.now()));
  await writeSynced(temporary, text2);
  const { count } = await countedEntries(outbox, MAX_OUTBOX_ENTRIES + 1, openFolder);
  if (count > MAX_OUTBOX_ENTRIES) {
    await rm2(temporary, { force: true });
    throw new BoardRefusal(
      "outbox-full",
      `the outbox of ${member} holds ${MAX_OUTBOX_ENTRIES} entries or more, the most it may hold, so nothing was written; the board removes the requests it has decided, and anything else in ${outbox} must be removed by hand`
    );
  }
  await rename2(temporary, path7.join(outbox, name));
}
async function countedEntries(outbox, most, openFolder) {
  let folder;
  try {
    folder = await openFolder(outbox);
  } catch (error) {
    if (error?.code === "ENOENT") return { count: 0, requests: [] };
    throw error;
  }
  const requests = [];
  let count = 0;
  try {
    while (count < most) {
      const entry = await folder.read();
      if (entry === null) break;
      count += 1;
      if (isRequest(entry)) requests.push(entry.name);
    }
  } finally {
    await folder.close();
  }
  return { count, requests };
}
function isRequest(entry) {
  return entry.isFile() && entry.name.endsWith(".json") && !entry.name.startsWith(".");
}

// src/local/record-store.mjs
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

// src/local/sqlite.mjs
async function loadSqlite() {
  const emitWarning = process.emitWarning;
  process.emitWarning = (warning, ...rest) => {
    if (isSqliteWarning(warning, rest[0])) return void 0;
    return emitWarning.call(process, warning, ...rest);
  };
  try {
    return await import("node:sqlite");
  } finally {
    process.emitWarning = emitWarning;
  }
}
function isSqliteWarning(warning, typeOrOptions) {
  const type = typeof typeOrOptions === "string" ? typeOrOptions : typeOrOptions?.type ?? warning?.name;
  return type === "ExperimentalWarning" && String(warning?.message ?? warning).startsWith("SQLite");
}

// src/local/record-store.mjs
var { DatabaseSync } = await loadSqlite();
var WRITER_BUSY_BOUND_MS = 100;
var WRITER_RETRY_MS = 5;
var UNAVAILABLE_CODES = /* @__PURE__ */ new Set([5, 6, 261, 262, 517, 776]);
var WRITER_PRAGMAS = `PRAGMA journal_mode = DELETE; PRAGMA synchronous = FULL; PRAGMA fullfsync = ON;`;
var SCHEMA = `
  CREATE TABLE IF NOT EXISTS posts (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    reply_to TEXT,
    record TEXT NOT NULL,
    acknowledged INTEGER NOT NULL DEFAULT 0,
    read INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS posts_by_sender ON posts (sender, seq);
  CREATE INDEX IF NOT EXISTS replies ON posts (reply_to, seq) WHERE reply_to IS NOT NULL;
  CREATE INDEX IF NOT EXISTS unacknowledged ON posts (recipient, seq) WHERE acknowledged = 0;
  CREATE TABLE IF NOT EXISTS facts (about TEXT NOT NULL, kind TEXT NOT NULL, record TEXT NOT NULL, PRIMARY KEY (about, kind)) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS unread ON posts (recipient, seq) WHERE read = 0;
  CREATE TRIGGER IF NOT EXISTS a_read_settles_its_post AFTER INSERT ON facts WHEN NEW.kind = 'read'
    BEGIN UPDATE posts SET read = 1 WHERE id = NEW.about; END;
  CREATE TABLE IF NOT EXISTS refusals (owner TEXT NOT NULL, request TEXT NOT NULL, code TEXT NOT NULL, why TEXT NOT NULL, PRIMARY KEY (owner, request)) WITHOUT ROWID;
`;
var INSERTS = {
  post: {
    sql: "INSERT OR IGNORE INTO posts (id, sender, recipient, reply_to, record) VALUES (?, ?, ?, ?, ?)",
    values: (post2) => [post2.id.toString(), post2.from.toString(), post2.to.toString(), post2.replyTo?.toString() ?? null, serialiseRecord(post2)]
  },
  fact: {
    sql: "INSERT OR IGNORE INTO facts (about, kind, record) VALUES (?, ?, ?)",
    values: (fact) => [fact.about.toString(), fact.fact, serialiseRecord(fact)]
  }
};
var OUTCOMES = {
  recorded: (statements, { records }) => {
    for (const record of records) statements.insert[record.kind].run(...INSERTS[record.kind].values(record));
  },
  acknowledged: (statements, { id }) => statements.acknowledge.run(id.toString()),
  refused: (statements, { owner, name, refusal }) => statements.refuse.run(owner.toString(), name, refusal.code, refusal.message),
  settled: () => {
  },
  deferred: () => {
  }
};
var RecordUnavailable = class extends Error {
  constructor(cause) {
    super(`the board's record is not available now: ${cause.message}`, { cause });
    this.name = "RecordUnavailable";
  }
};
function openRecordForWriting(file) {
  const database = open3(file, { busyBound: 0 });
  try {
    orUnavailable(() => {
      database.exec(WRITER_PRAGMAS);
      inTransaction(database, () => database.exec(SCHEMA));
    });
  } catch (error) {
    database.close();
    throw error;
  }
  return { ...readerOf(database), ...writerOf(database) };
}
function openRecordForReading(file) {
  if (!existsSync(file)) return void 0;
  const database = open3(file, { readOnly: true, busyBound: 0 });
  let made;
  try {
    made = orUnavailable(() => database.prepare("SELECT 1 FROM sqlite_master WHERE name = 'refusals'").get());
  } catch (error) {
    database.close();
    throw error;
  }
  if (made === void 0) {
    database.close();
    return void 0;
  }
  return readerOf(database);
}
function open3(file, { readOnly = false, busyBound }) {
  return orUnavailable(() => new DatabaseSync(file, { readOnly, timeout: busyBound }));
}
function readerOf(database) {
  const statements = {
    post: database.prepare("SELECT record FROM posts WHERE id = ?"),
    addressed: database.prepare("SELECT sender, recipient, acknowledged FROM posts WHERE id = ?"),
    facts: database.prepare("SELECT record FROM facts WHERE about = ?"),
    firstReply: database.prepare("SELECT record FROM posts WHERE reply_to = ? ORDER BY seq LIMIT 1"),
    refusal: database.prepare("SELECT code, why FROM refusals WHERE owner = ? AND request = ?"),
    postsFrom: database.prepare("SELECT record FROM posts WHERE sender = ? ORDER BY seq"),
    unacknowledgedTo: database.prepare("SELECT record FROM posts WHERE recipient = ? AND acknowledged = 0 ORDER BY seq"),
    unreadTo: database.prepare("SELECT record FROM posts WHERE recipient = ? AND read = 0 ORDER BY seq")
  };
  const iterate = function* iterate2(statement, key) {
    const rows = orUnavailable(() => statement.iterate(key));
    for (; ; ) {
      const { done, value } = orUnavailable(() => rows.next());
      if (done) return;
      yield parseRecord(value.record);
    }
  };
  const read = (statement, ...keys) => orUnavailable(() => statement.all(...keys)).map(({ record }) => parseRecord(record));
  const post2 = (id) => read(statements.post, id.toString())[0];
  const factsOf = (id) => facts([...read(statements.facts, id.toString()), ...read(statements.firstReply, id.toString())], id);
  return {
    post: post2,
    facts: factsOf,
    view: (id) => ({ post: post2(id), facts: factsOf(id) }),
    refusal: (owner, name) => {
      const row2 = orUnavailable(() => statements.refusal.get(owner.toString(), name));
      return row2 === void 0 ? void 0 : new BoardRefusal(row2.code, row2.why);
    },
    postsFrom: (member) => read(statements.postsFrom, member.toString()),
    unacknowledgedTo: (member) => iterate(statements.unacknowledgedTo, member.toString()),
    unreadTo: (member) => iterate(statements.unreadTo, member.toString()),
    addressed: (id) => {
      const row2 = orUnavailable(() => statements.addressed.get(id.toString()));
      return row2 === void 0 ? void 0 : { from: MemberId.parse(row2.sender), to: MemberId.parse(row2.recipient), acknowledged: row2.acknowledged === 1 };
    },
    close: () => database.close()
  };
}
function writerOf(database) {
  const statements = {
    insert: Object.fromEntries(Object.entries(INSERTS).map(([kind, { sql }]) => [kind, database.prepare(sql)])),
    refuse: database.prepare("INSERT OR IGNORE INTO refusals (owner, request, code, why) VALUES (?, ?, ?, ?)"),
    acknowledge: database.prepare("UPDATE posts SET acknowledged = 1 WHERE id = ?")
  };
  const reader = readerOf(database);
  const decideAll = async (chooses) => {
    const deadline = Date.now() + WRITER_BUSY_BOUND_MS;
    await onceAvailable(() => database.exec("BEGIN IMMEDIATE"), deadline);
    try {
      const decisions = orUnavailable(() => chooses.map((choose) => {
        const decision = choose(reader);
        OUTCOMES[decision.outcome](statements, decision);
        return decision;
      }));
      await onceAvailable(() => database.exec("COMMIT"), deadline);
      return decisions;
    } finally {
      if (database.isTransaction) database.exec("ROLLBACK");
    }
  };
  return {
    decideAll,
    decide: async (choose) => (await decideAll([choose]))[0]
  };
}
async function onceAvailable(work, deadline) {
  for (; ; ) {
    try {
      return work();
    } catch (error) {
      if (!UNAVAILABLE_CODES.has(error?.errcode)) throw error;
      if (Date.now() >= deadline) throw new RecordUnavailable(error);
    }
    await sleep(WRITER_RETRY_MS);
  }
}
function inTransaction(database, work) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    if (database.isTransaction) database.exec("ROLLBACK");
    throw error;
  }
}
function orUnavailable(work) {
  try {
    return work();
  } catch (error) {
    if (UNAVAILABLE_CODES.has(error?.errcode)) throw new RecordUnavailable(error);
    throw error;
  }
}

// src/local/adapter.mjs
var DECISION_BOUND_MS = 5e3;
var POLL_MS = 20;
var EMPTY_RECORD = Object.freeze({
  post: () => void 0,
  facts: () => ({}),
  addressed: () => void 0,
  view: () => ({ post: void 0, facts: {} }),
  refusal: () => void 0,
  postsFrom: () => [],
  unacknowledgedTo: () => [],
  unreadTo: () => []
});
function openLocalBoard(root) {
  const folder = boardFolder(root);
  return asPort({
    post: (message) => post(folder, message),
    take: (member, { timeout } = {}) => take(folder, member, timeout),
    markRead: (id, reader) => markRead(folder, id, reader),
    heartbeat: (member, ttl) => heartbeat(folder, member, ttl),
    facts: (id) => answerFromRecord(folder, (record) => record.facts(id)),
    present: (member) => present(folder, member),
    posts: (reader, from) => posts(folder, reader, from),
    nextUnread: (member, { session, timeout } = {}) => nextUnread(folder, member, requireSessionId(session), timeout),
    startRun: (member, session) => startRun(folder.handOvers(member), requireSessionId(session)),
    recordHandOver: (member, session, id) => recordHandOver({ root: folder.root, folder: folder.handOvers(member) }, requireSessionId(session), requireBoardId(id)),
    show: (reader, id) => show(folder, reader, id),
    armReceiver: (member, receiver) => armReceiver(folder, member, receiver),
    armedReceiver: (member) => armedReceiver(folder, member)
  });
}
async function post(folder, { from, to, text: text2, replyTo }) {
  const id = BoardId.fresh();
  await tidyOutbox(folder, from);
  const view = await submit(folder, from, { message: id }, postRequest({ to, text: text2, replyTo }));
  return { id, thread: view.post.thread };
}
async function markRead(folder, id, reader) {
  await tidyOutbox(folder, reader);
  const asked = { message: id, fact: ASKS.read, attempt: BoardId.fresh() };
  const known = await pollRecord(folder, (record) => ({ view: record.view(id), addressed: record.addressed(id) }));
  if (known !== void 0 && isSettled(known.view, reader, asked)) return { recorded: true };
  if (known !== void 0) refuseUnlessRecipient(known.addressed, reader, id);
  refuseUnlessDefined(await readGrants(folder.grants), reader);
  const written = await writeRequest(folder, reader, asked, readRequest());
  if (!await forwarderLive(folder)) return { recorded: false };
  if (await decisionOn(folder, reader, asked, written) === void 0) return { recorded: false };
  return { recorded: true };
}
async function submit(folder, writer, asked, request) {
  const settled = await pollRecord(folder, (record) => settledView(record, writer, asked));
  if (settled !== void 0) return settled;
  refuseUnlessDefined(await readGrants(folder.grants), writer);
  await refuseUnlessForwarderLive(folder);
  const view = await decisionOn(folder, writer, asked, await writeRequest(folder, writer, asked, request));
  if (view === void 0) throw queued(asked.message);
  return view;
}
async function decisionOn(folder, writer, asked, { name, file }) {
  const deadline = Date.now() + DECISION_BOUND_MS;
  for (; ; ) {
    const outcome = await pollRecord(folder, (record) => outcomeOf(record, writer, asked, name));
    if (outcome !== void 0) {
      await removeIfPresent(file);
      if (outcome.refusal !== void 0) throw outcome.refusal;
      return outcome.view;
    }
    if (Date.now() >= deadline) return void 0;
    await sleep2(POLL_MS);
  }
}
async function writeRequest(folder, member, asked, request) {
  const name = requestFileName(asked);
  const file = path8.join(folder.outbox(member), name);
  await writeIntoOutbox({ root: folder.root, outbox: folder.outbox(member), name, text: serialiseRequest(request), member });
  return { name, file };
}
function settledView(record, member, asked) {
  const view = record.view(asked.message);
  return isSettled(view, member, asked) ? view : void 0;
}
function outcomeOf(record, member, asked, name) {
  const view = settledView(record, member, asked);
  if (view !== void 0) return { view };
  const refusal = record.refusal(member, name);
  return refusal === void 0 ? void 0 : { refusal };
}
async function tidyOutbox(folder, member) {
  await clearStaleTemporaries([folder.outbox(member), folder.state(member)], Date.now());
  const { names } = await readOutbox(folder.outbox(member));
  if (names.length === 0) return;
  const decided = await pollRecord(folder, (record) => names.filter((name) => isDecided(record, { owner: member, name })));
  for (const name of decided ?? []) await removeIfPresent(path8.join(folder.outbox(member), name));
}
async function forwarderLive(folder) {
  return hasLiveForwarder(await readForwarderRecords(folder.forwarders), Date.now());
}
async function refuseUnlessForwarderLive(folder) {
  if (!await forwarderLive(folder)) {
    throw new BoardRefusal("no-board", `no forwarder is running for ${folder.root}, so nothing was posted; start one with \`board forward --watch <ms>\``);
  }
}
function queued(follow) {
  const why = `the forwarder did not take the request within ${DECISION_BOUND_MS} ms; it stays queued and is delivered when the forwarder catches up; follow it with \`board facts ${follow}\``;
  return new BoardRefusal("no-board", why, { id: follow.toString() });
}
async function take(folder, member, timeout) {
  await tidyOutbox(folder, member);
  const deadline = timeout === void 0 ? Infinity : Date.now() + timeout;
  for (; ; ) {
    const next = await answerFromRecord(folder, (record) => firstUnacknowledged(folder, record, member));
    if (next !== void 0) return taken(folder, member, next);
    if (Date.now() >= deadline) return void 0;
    await sleep2(Math.min(POLL_MS, deadline - Date.now()));
  }
}
async function firstUnacknowledged(folder, record, member) {
  const asked = await askedBy(folder, member, ASKS.acknowledge);
  for (const candidate of record.unacknowledgedTo(member)) if (!asked.has(candidate.id.toString())) return candidate;
  return void 0;
}
async function askedBy(folder, member, fact) {
  const asked = /* @__PURE__ */ new Set();
  for (const name of (await readOutbox(folder.outbox(member))).names) {
    const request = requestNameOrUndefined(name);
    if (request?.fact === fact) asked.add(request.message.toString());
  }
  return asked;
}
function requestNameOrUndefined(name) {
  try {
    return parseRequestFileName(name);
  } catch (error) {
    if (error instanceof BoardRefusal) return void 0;
    throw error;
  }
}
async function nextUnread(folder, member, session, timeout) {
  const deadline = timeout === void 0 ? Infinity : Date.now() + timeout;
  for (; ; ) {
    const next = await answerFromRecord(folder, (record) => firstNotHandedTo(record.unreadTo(member), folder.handOvers(member), session));
    if (next !== void 0) return messageOf(next);
    if (Date.now() >= deadline) return void 0;
    await sleep2(Math.min(POLL_MS, deadline - Date.now()));
  }
}
async function firstNotHandedTo(posts2, handOvers, session) {
  for (const post2 of posts2) if (!await isHandedTo(handOvers, session, post2.id)) return post2;
  return void 0;
}
function messageOf({ id, from, thread, text: text2 }) {
  return { id, from, thread, text: text2 };
}
async function show(folder, reader, id) {
  const post2 = await answerFromRecord(folder, (record) => record.post(id));
  if (post2 === void 0) throw new BoardRefusal("unknown-message", `the board holds no message ${id}`);
  if (!mayShow(await readGrants(folder.grants), reader, post2)) throw new BoardRefusal("not-granted", `${reader} may not read the message ${id}`);
  return post2;
}
function taken(folder, member, { id, from, thread, text: text2 }) {
  const asked = () => ({ message: id, fact: ASKS.acknowledge, attempt: BoardId.fresh() });
  const ack = async () => {
    await writeRequest(folder, member, asked(), acknowledgeRequest());
  };
  return { message: messageOf({ id, from, thread, text: text2 }), ack };
}
async function heartbeat(folder, member, ttl) {
  await tidyOutbox(folder, member);
  const beat = heartbeatFor(Date.now(), ttl);
  await writeInBoard(folder.root, folder.heartbeat(member), serialiseHeartbeat(beat));
  return { until: beat.until };
}
async function present(folder, member) {
  const text2 = await membersStateText(folder, member, folder.heartbeat(member));
  return text2 !== void 0 && isPresent(parseHeartbeat(text2), Date.now());
}
async function armReceiver(folder, member, receiver) {
  const handOvers = folder.handOvers(member);
  const handedOver = await messagesHandedOver(handOvers);
  const read = await pollRecord(folder, (record) => handedOver.filter((id) => record.facts(BoardId.parse(id)).read !== void 0));
  if (read !== void 0) await removeHandOversOfRead(handOvers, read);
  await writeInBoard(folder.root, folder.receiver(member), serialiseArmedReceiver(requireBoardId(receiver)));
}
async function armedReceiver(folder, member) {
  const text2 = await unlessUnreadable(() => textIfPresent(folder.receiver(member)), void 0);
  if (text2 === void 0) return void 0;
  const refusal = await stateFolderRefusal(folder, member);
  if (refusal !== void 0) throw refusal;
  return parseArmedReceiver(text2);
}
async function membersStateText(folder, member, file) {
  const text2 = await unlessUnreadable(() => textIfPresent(file), void 0);
  if (text2 === void 0) return void 0;
  return await stateFolderRefusal(folder, member) === void 0 ? text2 : void 0;
}
async function stateFolderRefusal(folder, member) {
  const grants = await readGrants(folder.grants);
  const user = userOf(grants, member);
  const uid = (await stat(folder.state(member))).uid;
  return membersFolderRefusal({ grants, userIds: userIdsOf(user === void 0 ? [] : [user]), member, uid, what: "the state folder" });
}
async function posts(folder, reader, from) {
  await tidyOutbox(folder, reader);
  if (!mayRead(await readGrants(folder.grants), reader, from)) throw new BoardRefusal("not-granted", `${reader} may not read the posts of ${from}`);
  return answerFromRecord(folder, (record) => record.postsFrom(from));
}
async function pollRecord(folder, query) {
  try {
    return await readRecord(folder, query);
  } catch (error) {
    if (error instanceof RecordUnavailable) return void 0;
    throw error;
  }
}
async function answerFromRecord(folder, query) {
  const deadline = Date.now() + DECISION_BOUND_MS;
  for (; ; ) {
    try {
      return await readRecord(folder, query);
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
      if (Date.now() >= deadline) throw new BoardRefusal("no-board", `${error.message}; a running forwarder finishes what a stopped one left`);
    }
    await sleep2(POLL_MS);
  }
}
async function readRecord(folder, query) {
  const record = openRecordForReading(folder.record);
  if (record === void 0) return query(EMPTY_RECORD);
  try {
    return await query(record);
  } finally {
    record.close();
  }
}

// src/local/forwarding.mjs
import { randomBytes as randomBytes3 } from "node:crypto";
import { lstat } from "node:fs/promises";
import path9 from "node:path";
import { setImmediate as otherWorkFirst, setTimeout as sleep3 } from "node:timers/promises";
async function runForwarder(root, { watch, emit: emit2, clock = Date.now, signal, openRecord = openRecordForWriting }) {
  const folder = boardFolder(root);
  await makeForwarderFolders(folder);
  const holder = randomBytes3(8).toString("hex");
  await takeForwarderRecord(folder.forwarders, forwarderRecord(holder, clock(), watch), clock());
  const keeping = keepForwarderRecord(folder.forwarders, holder, watch, clock);
  const run = { record: void 0, userIds: userIdCache(), clock };
  try {
    await clearStaleTemporaries([folder.root, folder.forwarders], clock());
    run.record = await recordOnceAvailable(folder, watch ?? 0, openRecord);
    emit2({ forwarding: root });
    for (; ; ) {
      const line = await forwardOnce(folder, run);
      throwIfRenewalFailed(keeping);
      if (watch === void 0) return line;
      if (didSomething(line)) emit2(line);
      if (!await sleptUnlessStopped(watch, signal)) return { stopped: root };
    }
  } finally {
    run.record?.close();
    await keeping.stop();
    await releaseForwarderRecord(folder.forwarders, holder);
  }
}
function throwIfRenewalFailed(keeping) {
  const failure = keeping.failure();
  if (failure !== void 0) throw failure;
}
async function makeForwarderFolders(folder) {
  for (const made of [folder.root, folder.members, folder.grants, folder.forwarders]) await makeBoardFolder(folder.root, made);
}
async function recordOnceAvailable(folder, watch, openRecord) {
  for (; ; ) {
    try {
      return openRecord(folder.record);
    } catch (error) {
      if (!(error instanceof RecordUnavailable)) throw error;
    }
    await sleep3(Math.max(watch, 20));
  }
}
async function forwardOnce(folder, run) {
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  try {
    await decideRequests(folder, run, await grantsOrRefusal(folder, run.userIds), pass);
  } catch (error) {
    if (!(error instanceof RecordUnavailable)) throw error;
  }
  return { pass };
}
async function decideRequests(folder, run, judged, pass) {
  const now = new Date(run.clock()).toISOString();
  const entries = [];
  for (const owner of grantedMembers(judged.grants)) {
    await otherWorkFirst();
    entries.push(...await takenRequests(folder, run, { ...judged, owner, now }));
  }
  if (entries.length === 0) return;
  const decisions = await run.record.decideAll(entries.map((entry) => (held) => decideRequest({ record: held, grants: judged.grants, userIds: judged.userIds, entry, now })));
  for (const { outcome } of decisions) if (Object.hasOwn(pass, outcome)) pass[outcome] += 1;
}
async function takenRequests(folder, { record }, { grants, userIds, owner, now }) {
  const outbox = folder.outbox(owner);
  const uid = await outboxOwner(outbox);
  if (uid === void 0) return [];
  const { names: listed, overfull } = await unlessUnreadable(() => readOutbox(outbox), { names: [], overfull: false });
  if (overfull) return [];
  const taken2 = [];
  for (const name of namesToDecide({ grants, userIds, owner, uid, names: listed })) {
    if (isDecided(record, { owner, name })) continue;
    const take2 = whatToTake({ record, grants, userIds, entry: { owner, uid, name }, now });
    if (take2 === "nothing") continue;
    const content = await takeMembersFile(path9.join(outbox, name), { owner: uid, maxBytes: MAX_REQUEST_BYTES, body: take2 === "text" });
    if (content !== void 0) taken2.push({ owner, uid, name, ...content });
  }
  return taken2;
}
function grantedMembers(grants) {
  return grants instanceof BoardRefusal ? [] : [...grants.keys()].map((id) => MemberId.parse(id));
}
function didSomething({ pass }) {
  return Object.values(pass).some((count) => count > 0);
}
async function sleptUnlessStopped(watch, signal) {
  if (signal?.aborted) return false;
  try {
    await sleep3(watch, void 0, { signal });
    return true;
  } catch (error) {
    if (error?.name === "AbortError") return false;
    throw error;
  }
}
async function outboxOwner(outbox) {
  return unlessUnreadable(async () => {
    try {
      const status = await lstat(outbox);
      return status.isDirectory() ? status.uid : void 0;
    } catch (error) {
      if (error?.code === "ENOENT") return void 0;
      throw error;
    }
  }, void 0);
}
async function grantsOrRefusal(folder, userIds) {
  try {
    const grants = await readGrants(folder.grants);
    return { grants, userIds: userIds([...grants.values()].map(({ user }) => user).filter((user) => user !== void 0)) };
  } catch (error) {
    if (error instanceof BoardRefusal) return { grants: error, userIds: /* @__PURE__ */ new Map() };
    throw error;
  }
}

// src/open-board.mjs
var ADAPTERS2 = {
  local: ({ folder }) => ({ port: openLocalBoard(folder), forward: (options) => runForwarder(folder, options) }),
  nats: () => {
    throw new BoardRefusal("not-supported", "the NATS board is not available in this build");
  }
};
function openBoard(config) {
  return ADAPTERS2[config.adapter](config);
}

// src/process-io.mjs
function processIo() {
  const board = async () => openBoard(readConfig({ env: process.env, platform: process.platform, readFile: readFileSync, homedir: homedir() }));
  const stopSignal = () => {
    const stop = new AbortController();
    for (const signal of ["SIGTERM", "SIGINT"]) process.once(signal, () => stop.abort());
    return stop.signal;
  };
  return {
    board,
    port: async () => (await board()).port,
    readStdin: async () => process.stdin.isTTY ? "" : text(process.stdin),
    emit,
    stopSignal,
    receiverEffects: () => {
      const stopped = stopSignal();
      return { now: Date.now, sessionEnded, stopped: () => stopped.aborted, run: runToItsEnd };
    }
  };
}
function emit(value) {
  process.stdout.write(`${JSON.stringify(value)}
`);
}
function finish({ exitCode, value, stderr }) {
  emit(value);
  if (stderr !== void 0) process.stderr.write(stderr);
  process.exitCode = exitCode;
}
async function runToItsEnd([command, ...args]) {
  const status = await new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, { stdio: ["ignore", process.stderr, process.stderr] });
    } catch (error) {
      resolve(error.code ?? error.message);
      return;
    }
    child.once("error", (error) => resolve(error.code ?? error.message));
    child.once("exit", (code, signal) => resolve(code ?? signal));
  });
  return { status };
}

// src/receiver/harness-rows.mjs
var SESSION2 = "{session}";
var TEXT = "{text}";
var HARNESS_ROWS = Object.freeze({
  claude: row({
    handOver: { by: "exit", stream: "stderr", status: 2 },
    prompt: { by: "json", field: "prompt" },
    session: { from: "event", field: "session_id" },
    run: { from: "event", field: "source", starts: ["startup", "resume", "fork"] },
    armedByEvents: true,
    maxBytes: 5e4
  }),
  pi: row({ handOver: { by: "exit", stream: "stdout", status: 0 }, prompt: { by: "text" }, session: { from: "argument" }, run: { from: "argument", starts: ["startup", "new", "resume", "fork"] }, armedByEvents: true }),
  codex: row({
    handOver: { by: "command", argv: ["codex", "queue", "--thread", "{session}", "--message", "{text}"] },
    prompt: { by: "json", field: "prompt" },
    session: { from: "argument" },
    run: { from: "none" },
    armedByEvents: false,
    maxBytes: 1e5
  })
});
function harnessRow(name) {
  if (!Object.hasOwn(HARNESS_ROWS, name)) {
    throw new BoardRefusal("bad-invocation", `there is no harness ${JSON.stringify(name)}; the harnesses are ${Object.keys(HARNESS_ROWS).join(", ")}`);
  }
  return HARNESS_ROWS[name];
}
function handOverCommand(harness, { session, text: text2 }) {
  return harness.handOver.argv.map((part) => ({ [SESSION2]: session.toString(), [TEXT]: text2 })[part] ?? part);
}
var SESSION_SOURCES = {
  event: ({ field }, { input, argument }) => {
    if (argument !== void 0) throw new BoardRefusal("bad-invocation", `this harness gives its session in its event's ${JSON.stringify(field)}, so the receiver takes no --session`);
    const session = jsonObjectOrUndefined(input)?.[field];
    if (session === void 0) throw new BoardRefusal("bad-invocation", `this harness gives its session in its event's ${JSON.stringify(field)}, and the event on standard input has none, so the receiver does not start`);
    return session;
  },
  argument: (source, { argument }) => {
    if (argument === void 0) throw new BoardRefusal("bad-invocation", "this harness gives its session as --session, and none was given, so the receiver does not start");
    return argument;
  }
};
function sessionOf(harness, given) {
  return SessionId.parse(SESSION_SOURCES[harness.session.from](harness.session, given));
}
var RUN_SOURCES = {
  event: ({ field, starts }, { input, sessionStart }) => {
    if (sessionStart !== void 0) throw new BoardRefusal("bad-invocation", `this harness says a new run starts in its event's ${JSON.stringify(field)}, so the receiver takes no --session-start`);
    return starts.includes(jsonObjectOrUndefined(input)?.[field]);
  },
  argument: ({ starts }, { sessionStart }) => starts.includes(sessionStart),
  none: (source, { sessionStart }) => {
    if (sessionStart !== void 0) throw new BoardRefusal("bad-invocation", "this harness holds each session in one run, so the receiver takes no --session-start");
    return false;
  }
};
function startsRun(harness, given) {
  return RUN_SOURCES[harness.run.from](harness.run, given);
}
function promptOf(harness, input) {
  const { by, field } = harness.prompt;
  if (by === "text" || input === "") return input;
  const event = jsonObjectOrUndefined(input);
  const text2 = event?.[field] ?? "";
  if (event === void 0 || typeof text2 !== "string") throw new BoardRefusal("bad-invocation", `the event's input is a JSON object holding any prompt's text in ${JSON.stringify(field)}`);
  return text2;
}
function row({ handOver, prompt, session, run, armedByEvents, maxBytes }) {
  return Object.freeze({ handOver: Object.freeze(handOver), prompt: Object.freeze(prompt), session: Object.freeze(session), run: Object.freeze(run), armedByEvents, ...maxBytes === void 0 ? {} : { maxBytes } });
}
function jsonObjectOrUndefined(text2) {
  try {
    const value = JSON.parse(text2);
    return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
  } catch {
    return void 0;
  }
}

// src/receiver/frame.mjs
var HEADER = new RegExp(`Message (?<id>${ULID_SOURCE}) on thread ${ULID_SOURCE} from ${MEMBER_ID_SOURCE}, verified by the board, \\d+ characters follow:\\n`, "g");
var LENGTH_DIGITS = 7;
var SENDERS_LINE = "| ";
var LINE_BREAK = /\r\n|[\r\n\u2028\u2029\u0085\v\f]/g;
function framed(message, { reader, maxBytes = Infinity }) {
  const whole = frameOf(message, sendersLines(message.text));
  if (Buffer.byteLength(whole) <= maxBytes) return whole;
  const pointer = `
[The message goes on: its whole text is ${message.text.length} characters; read it with: board show ${message.id} --as ${reader}]`;
  const fixed = Buffer.byteLength(frameOf(message, pointer, "9".repeat(LENGTH_DIGITS)));
  return frameOf(message, `${startWithin(sendersLines(message.text), maxBytes - fixed)}${pointer}`);
}
function framedIds(prompt) {
  const text2 = prompt.replaceAll("\r\n", "\n");
  const closed = [...text2.matchAll(HEADER)].filter((match) => text2.includes(closingLine(match.groups.id), match.index + match[0].length - 1));
  return [...new Set(closed.map((match) => match.groups.id))].map((id) => BoardId.parse(id));
}
function sendersLines(text2) {
  return `${SENDERS_LINE}${text2.replace(LINE_BREAK, (lineBreak) => `${lineBreak}${SENDERS_LINE}`)}`;
}
function closingLine(id) {
  return `
End of message ${id}.`;
}
function frameOf({ id, thread, from }, body, length = String(body.length)) {
  return `Message ${id} on thread ${thread} from ${from}, verified by the board, ${length} characters follow:
${body}${closingLine(id)}`;
}
function startWithin(text2, bytes) {
  let start = "";
  let used = 0;
  for (const character of text2) {
    used += Buffer.byteLength(character);
    if (used > bytes) break;
    start += character;
  }
  return start;
}

// src/receiver/read-door.mjs
async function readFromPrompt({ port, member, harness, input }) {
  const outcome = { read: [], queued: [], refused: [] };
  for (const id of framedIds(promptOf(harness, input))) {
    try {
      const { recorded } = await port.markRead(id, member);
      outcome[recorded ? "read" : "queued"].push(id.toString());
    } catch (error) {
      if (!(error instanceof BoardRefusal)) throw error;
      outcome.refused.push({ id: id.toString(), refused: error.code });
    }
  }
  return outcome;
}
async function readForReceiver(input) {
  try {
    return await readFromPrompt(input);
  } catch (error) {
    return { read: [], queued: [], refused: [], readFailed: error.message };
  }
}

// src/receiver/receiver.mjs
var HEARTBEAT_TTL_MS = 3e4;
var HEARTBEAT_EVERY_MS = HEARTBEAT_TTL_MS / 3;
var WAIT_SLICE_MS = 500;
async function receive({ port, member, harness, session, newRun = false, timeout, receiver, effects }) {
  requireSessionId(session);
  const outcome = { handedOver: [], failed: [] };
  const endedFirst = endedInItsProcess(effects);
  if (endedFirst !== void 0) return { ...outcome, ended: endedFirst };
  await port.armReceiver(member, receiver);
  if (newRun) await port.startRun(member, session);
  const deadline = timeout === void 0 ? Infinity : effects.now() + timeout;
  let heartbeatDue = -Infinity;
  for (; ; ) {
    const ended = await whyItMustEnd({ port, member, receiver, effects }) ?? (effects.now() >= deadline ? "timeout" : void 0);
    if (ended !== void 0) return { ...outcome, ended };
    if (effects.now() >= heartbeatDue) heartbeatDue = await keepHeartbeat(port, member, effects.now());
    const wait = Math.min(WAIT_SLICE_MS, deadline - effects.now(), heartbeatDue - effects.now());
    const message = await port.nextUnread(member, { session, timeout: wait });
    if (message === void 0) continue;
    const endedHolding = await whyItMustEnd({ port, member, receiver, effects });
    if (endedHolding !== void 0) return { ...outcome, ended: endedHolding };
    if (!await port.recordHandOver(member, session, message.id)) continue;
    const text2 = framed(message, { reader: member, maxBytes: harness.maxBytes });
    const exit = await HAND_OVERS[harness.handOver.by]({ harness, session, message, text: text2, effects, outcome });
    if (exit !== void 0) return { ...outcome, ended: "handed-over", exit };
  }
}
var HAND_OVERS = {
  exit: async ({ harness, message, text: text2, outcome }) => {
    outcome.handedOver.push(message.id.toString());
    return { stream: harness.handOver.stream, status: harness.handOver.status, text: text2 };
  },
  command: async ({ harness, session, message, text: text2, effects, outcome }) => {
    const { status } = await effects.run(handOverCommand(harness, { session, text: text2 }));
    if (status === 0) outcome.handedOver.push(message.id.toString());
    else outcome.failed.push({ id: message.id.toString(), status });
    return void 0;
  }
};
function endedInItsProcess(effects) {
  if (effects.stopped()) return "stopped";
  if (effects.sessionEnded()) return "session-ended";
  return void 0;
}
async function whyItMustEnd({ port, member, receiver, effects }) {
  const ended = endedInItsProcess(effects);
  if (ended !== void 0) return ended;
  const armed = await port.armedReceiver(member);
  if (armed === void 0) return "not-armed";
  if (!receiver.equals(armed)) return "newer-receiver";
  return void 0;
}
async function keepHeartbeat(port, member, now) {
  await port.heartbeat(member, HEARTBEAT_TTL_MS);
  return now + HEARTBEAT_EVERY_MS;
}

// src/receiver/commands.mjs
var RECEIVE = subcommand(
  "--as <id> --harness <name> [--session <name>] [--session-start <name>] [--timeout <ms>]",
  "Writes read for the messages framed in the session event on standard input where the harness gives one, then arms the member <id>'s receiver for this session, retiring the earlier one, and hands the session each unread message it was not yet handed in its current run, as the harness's row says, until a newer receiver is armed, the session ends, the receiver is stopped or the timeout passes. The session comes from the event where the harness gives it there, and from --session otherwise. A new run of the session starts where the event says so for a harness that gives it there, and where --session-start names a reason that starts one otherwise.",
  async ({ as, harness: name, session: argument, sessionStart, timeout }, io) => {
    const harness = harnessRow(name);
    const input = harness.armedByEvents ? await io.readStdin() : "";
    const session = sessionOf(harness, { input, argument });
    const newRun = startsRun(harness, { input, sessionStart });
    const port = await io.port();
    const reads = harness.armedByEvents ? await readForReceiver({ port, member: as, harness, input }) : NOTHING_READ;
    const outcome = await receive({ port, member: as, harness, session, newRun, timeout, receiver: BoardId.fresh(), effects: io.receiverEffects() });
    return answerFor({ ...reads, ...outcome });
  }
);
var READ = subcommand(
  "--as <id> --harness <name>",
  "Reads the harness's prompt-side event on standard input and marks read, as <id>, each message framed in the prompt's text.",
  async ({ as, harness: name }, io) => {
    const harness = harnessRow(name);
    return readFromPrompt({ port: await io.port(), member: as, harness, input: await io.readStdin() });
  }
);
var NOTHING_READ = Object.freeze({ read: [], queued: [], refused: [] });
var EXIT_STREAMS = {
  stderr: (value, { status, text: text2 }) => new Answer(value, { exitCode: status, stderr: text2 }),
  stdout: (value, { status, text: text2 }) => new Answer({ ...value, text: text2 }, { exitCode: status })
};
function answerFor({ exit, ...value }) {
  return exit === void 0 ? value : EXIT_STREAMS[exit.stream](value, exit);
}

// bin/board-receive.mjs
finish(await runSingleCommand("board-receive", RECEIVE, process.argv.slice(2), processIo(), { forHarness: true }));

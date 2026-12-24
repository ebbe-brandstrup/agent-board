import { framedIds } from '../../../../src/receiver/frame.mjs';

/**
 * How often the board handed a message to the model, read from what each request showed it, whatever
 * interface the harness speaks.
 */

/**
 * What one request to the model shows it of the board: the id of each frame standing anywhere in
 * the conversation it carries, once for each time it stands there, and whether it offers the model
 * tools, as the session's own requests do and a harness's side requests, such as a title's, do not.
 *
 * @param {object} request the request's body
 * @returns {{ offersTools: boolean, ids: string[] }}
 */
export function shownIn(request) {
  const ids = textsOf(request).flatMap(eachFrameApart).flatMap((piece) => framedIds(piece)).map(String);
  return { offersTools: Array.isArray(request.tools) && request.tools.length > 0, ids };
}

/** A frame's closing line, after which the text holds the next frame, if any. */
const AFTER_A_FRAME = /(?<=\nEnd of message [0-9A-Z]{26}\.)/;

/**
 * The text cut after each frame's closing line, so each piece holds one frame at most: the board's
 * frame reader names each message once however often it stands in a text, and a count of hand-overs
 * needs each time it stands.
 */
function eachFrameApart(text) {
  return text.split(AFTER_A_FRAME);
}

/**
 * How many times the message `id` was put into the session's conversation: each time a request of
 * the session's shows it standing more often than the request before did. A request repeated with
 * the same conversation, as after an abort, adds none; a frame standing twice in a conversation, or
 * shown again after a compaction dropped it, was handed twice.
 *
 * @param {{ offersTools: boolean, ids: string[] }[]} requests what each request showed, in order (`shownIn`)
 * @param {string} id
 * @returns {number}
 */
export function timesHanded(requests, id) {
  return handedPerRun(requests, id, []).reduce((sum, handed) => sum + handed, 0);
}

/**
 * How many times the message `id` was put into the conversation by each run of the session, as
 * `timesHanded` counts it: a run is the requests from one of `starts` to the next, the first run
 * starting at the first request. Each request is weighed against the one before it, whichever run
 * that one was, so a run taking up a conversation that already shows the frame is not counted for it.
 * Where the harness saved the conversation a run takes up with what the run before handed and never
 * sent, its first request shows that conversation, and one of its rise there is the run before's: what
 * a run finds in the conversation it takes up is not its own hand-over. That one is given the run
 * before on the harness's fact, not on what the saved conversation shows, so a run that hands one
 * message twice before its first request is counted once for itself there. It takes two faults: a
 * receiver of such a harness hands one wake and ends, and the next arms only as that wake enters the
 * conversation, so a second hand-over comes after the first request.
 *
 * @param {{ offersTools: boolean, ids: string[] }[]} requests what each request showed, in order (`shownIn`)
 * @param {string} id
 * @param {{ at: number, savedUnsent: boolean }[]} starts each run's start after the first run's, ascending: the
 *   index in `requests` of its first request, and whether the conversation it takes up was saved holding
 *   what the run before handed and never sent
 * @returns {number[]} one count for each run, `starts.length + 1` in all
 */
export function handedPerRun(requests, id, starts) {
  const handed = Array.from({ length: starts.length + 1 }, () => 0);
  let before = 0;
  let runBefore = 0;
  requests.forEach(({ offersTools, ids }, index) => {
    if (!offersTools) return;
    const run = starts.filter(({ at }) => at <= index).length;
    const standing = ids.filter((each) => each === id).length;
    const rise = Math.max(0, standing - before);
    const unsent = run > runBefore && starts[run - 1].savedUnsent ? Math.min(rise, 1) : 0;
    if (unsent > 0) handed[run - 1] += unsent;
    handed[run] += rise - unsent;
    before = standing;
    runBefore = run;
  });
  return handed;
}

/**
 * Where the message `id`'s frame stands in one request, each time it stands there: the path of the
 * text holding it, such as `contents.3.parts.0.text`, and up to `CONTEXT` characters of that text
 * before it, so a case that finds a message handed twice can tell a frame the board handed again from
 * one the harness carried twice, such as a tool's output shown again.
 *
 * @param {object} request the request's body
 * @param {string} id
 * @returns {{ path: string, before: string }[]}
 */
export function whereShown(request, id) {
  return textsWithPaths(request).flatMap(({ path, text }) => framesOf(text, id).map((at) => ({ path, before: text.slice(Math.max(0, at - CONTEXT), at) })));
}

/** How much of a text before a frame `whereShown` gives. */
const CONTEXT = 200;

/** Where in `text` each frame of `id` begins. */
function framesOf(text, id) {
  let at = 0;
  return eachFrameApart(text).flatMap((piece) => {
    const start = at;
    at += piece.length;
    return framedIds(piece).map(String).includes(id) ? [start + piece.indexOf(`Message ${id}`)] : [];
  });
}

/** Every text a request holds, depth first, in its order, with the path of keys that reaches it. */
function textsWithPaths(value, path = []) {
  if (typeof value === 'string') return [{ path: path.join('.'), text: value }];
  if (value !== null && typeof value === 'object') return Object.entries(value).flatMap(([key, each]) => textsWithPaths(each, [...path, key]));
  return [];
}

/** Every text a request holds, depth first, in its order. */
function textsOf(value) {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(textsOf);
  if (value !== null && typeof value === 'object') return Object.values(value).flatMap(textsOf);
  return [];
}

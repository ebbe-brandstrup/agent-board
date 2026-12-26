import { createServer } from 'node:http';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { anthropicAnswer, anthropicTurn } from '../../values/scripted-model/anthropic.mjs';
import { responsesAnswer, responsesTurn } from '../../values/scripted-model/openai-responses.mjs';
import { geminiAnswer, geminiTurn } from '../../values/scripted-model/gemini.mjs';
import { answerTo } from '../../values/scripted-model/script.mjs';
import { handedPerRun, shownIn, timesHanded, whereShown } from '../../values/scripted-model/hand-overs.mjs';

/** Each model interface the scripted model speaks: the path a harness posts its requests to, how a request's turn is read, and how an answer is written. */
const INTERFACES = Object.freeze({
  anthropic: { path: /^\/v1\/messages(\?|$)/, turn: anthropicTurn, answer: anthropicAnswer },
  'openai-responses': { path: /^\/v1\/responses(\?|$)/, turn: responsesTurn, answer: responsesAnswer },
  gemini: { path: /^\/v1beta\/models\/[^/:]+:streamGenerateContent(\?|$)/, turn: geminiTurn, answer: geminiAnswer },
});

/**
 * A model on the machine's loopback alone, which answers a harness by the script (`answerTo`) in
 * the model interface `modelInterface`, so a test decides when a turn runs and which tool it calls,
 * with no login and no model paid for. A request to any other path is refused 404.
 *
 * @param {keyof typeof INTERFACES} modelInterface
 * @param {Parameters<typeof answerTo>[1]} settings what the script is given besides the turn
 * @returns {Promise<{ url: string, turns: object[], handOvers: (id: string) => number, requestsSoFar: () => number, sessionRequestsSoFar: () => number, handOversPerRun: (id: string, starts: { at: number, savedUnsent: boolean }[]) => number[], whereShown: (id: string, from?: number) => { request: number, offersTools: boolean, frames: { path: string, before: string }[] }[], carrying: (id: string) => number, pause: (holds?: (carried: { offersTools: boolean, ids: string[] }) => boolean) => { held: object[], givenUp: object[], resume: () => void }, close: () => Promise<void> }>}
 *   `url` the model's base URL; `turns` each turn it was asked to answer, with its answer, in order;
 *   `handOvers(id)` how many times the message `id` was put into the session's conversation, read
 *   from every request's whole conversation, a request repeated with the same one adding none (`timesHanded`);
 *   `requestsSoFar()` how many requests it was sent, so a case can mark where a run starts, and
 *   `sessionRequestsSoFar()` how many of them were the session's own, offering tools;
 *   `handOversPerRun(id, starts)` the same count for each run, its runs starting at `starts` (`handedPerRun`);
 *   `whereShown(id, from)` each request from the `from`th on whose conversation shows the message `id`, with where each of its frames stands (`whereShown`);
 *   `carrying(id)` how many of the session's requests carried the message `id` anywhere in their conversation; `pause(holds)` holds the answer to every turn asked from
 *   then on whose request `holds`, by what it carries (`shownIn`), every one by default, listing each in `held`, and in `givenUp` once the harness no longer waits for its answer, as after an abort, until `resume()` is called, so a case can see the session
 *   once the harness has asked for the answer to a tool's result and before it has one
 */
export async function startScriptedModel(modelInterface, settings) {
  const { path, turn, answer } = INTERFACES[modelInterface];
  const turns = [];
  const shown = [];
  const bodies = [];
  let answered = 0;
  let paused;
  const server = createServer(async (request, response) => {
    if (request.method !== 'POST' || !path.test(request.url)) return response.writeHead(404).end();
    const body = JSON.parse(await text(request));
    const carried = shownIn(body);
    shown.push(carried);
    bodies.push(body);
    const asked = turn(body);
    await heldWhile(paused, asked, carried, response);
    const decision = answerTo(asked, settings);
    turns.push({ ...asked, decision });
    const { status = 200, contentType, body: written } = answer(body, decision, String((answered += 1)));
    response.writeHead(status, { 'content-type': contentType }).end(written);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    turns,
    handOvers: (id) => timesHanded(shown, id),
    requestsSoFar: () => shown.length,
    sessionRequestsSoFar: () => shown.filter(({ offersTools }) => offersTools).length,
    handOversPerRun: (id, starts) => handedPerRun(shown, id, starts),
    whereShown: (id, from = 0) => bodies.slice(from).map((body, index) => ({ request: from + index, offersTools: shown[from + index].offersTools, frames: whereShown(body, id) })).filter(({ frames }) => frames.length > 0),
    carrying: (id) => shown.filter(({ offersTools, ids }) => offersTools && ids.includes(id)).length,
    pause: (holds = () => true) => {
      let resume;
      const pause = { holds, held: [], givenUp: [], resumed: new Promise((resolve) => { resume = resolve; }) };
      paused = pause;
      return { held: pause.held, givenUp: pause.givenUp, resume: () => { paused = undefined; resume(); } };
    },
    close: () => closed(server),
  };
}

/** Resolves at once where `pause` is undefined or does not hold a request carrying `carried`; otherwise lists `asked` as held, and as given up where the harness closes its request meanwhile, and resolves once the pause is resumed. */
async function heldWhile(pause, asked, carried, response) {
  if (pause === undefined || !pause.holds(carried)) return;
  pause.held.push(asked);
  response.once('close', () => pause.givenUp.push(asked));
  await pause.resumed;
}

/**
 * A proxy on the machine's loopback that refuses every request a harness sends it, for any host,
 * and records each host asked for. It forwards nothing, so a harness that takes it as its proxy
 * reaches no host but the scripted model, which it is told to reach directly.
 *
 * @returns {Promise<{ url: string, refused: string[], close: () => Promise<void> }>}
 */
export async function startRefusingProxy() {
  const refused = [];
  const server = createServer((request, response) => {
    refused.push(request.url);
    response.writeHead(403).end();
  });
  server.on('connect', (request, socket) => {
    refused.push(request.url);
    socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { url: `http://127.0.0.1:${server.address().port}`, refused, close: () => closed(server) };
}

async function closed(server) {
  server.closeAllConnections();
  server.close();
  await once(server, 'close');
}

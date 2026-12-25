/**
 * The Gemini interface, as agy speaks it to the scripted model: the turn a request carries, and the
 * answer a decision of the script's (`script.mjs`) is written as.
 */

/**
 * The turn a `streamGenerateContent` request carries: every content after the model's last answer,
 * read as whether the last of them holds a tool's response, and their text. agy puts what it tells
 * the model beside a tool's response, such as a background command's end, into that response's
 * output or error, so a response's text is those; a canceled tool's response can carry such a notice
 * into the turn its user's next prompt starts. A prompt the user typed is its text alone, without the
 * context agy adds after it, and what a hook has agy tell the model beside it, in a content of its own or
 * in the prompt's, is `added`, apart from the text.
 *
 * @param {{ contents: { role?: string, parts?: object[] }[] }} request the request's body
 * @returns {{ carriesToolResult: boolean, text: string, added?: string }} `added` where a hook had agy tell the model something
 * @throws {Error} where the request holds no content
 */
export function geminiTurn(request) {
  const turn = request.contents.slice(request.contents.findLastIndex(isModelAnswer) + 1);
  const given = turn.filter((content) => !isAddedContext(content));
  if (given.length === 0) throw new Error('a Gemini request holds a content');
  const added = joined([...turn.filter(isAddedContext).flatMap(partsOf).map(({ text }) => text), ...given.flatMap(partsOf).flatMap(addedBeside)]);
  return { carriesToolResult: partsOf(given.at(-1)).some(isResponse), text: joined(given.flatMap(partsOf).map(partText)), ...(added === '' ? {} : { added }) };
}

const partsOf = ({ parts = [] }) => parts;

const joined = (texts) => texts.filter((text) => text !== '').join('\n');

/** Whether a content is a message a hook had agy add for its model. */
const isAddedContext = ({ parts = [] }) => parts.length === 1 && /^The following system message was injected by a PreInvocation hook:$/m.test(parts[0].text ?? '');

const isResponse = (part) => part.functionResponse !== undefined;

/** Whether `content` is the model's answer: text or a tool call of its own, which agy sends back under the model's role, as it sends a tool's response. */
const isModelAnswer = ({ role, parts = [] }) => role === 'model' && !parts.some(isResponse);

function partText(part) {
  if (isResponse(part)) return responseText(part.functionResponse.response);
  return typeof part.text === 'string' ? typedOrWhole(part.text) : '';
}

/** How agy wraps a prompt its user typed, and hook system messages placed beside it. */
const USER_REQUEST = /<USER_REQUEST>\n?(?<typed>[\s\S]*?)\n?<\/USER_REQUEST>/g;
const SYSTEM_MESSAGE = /<SYSTEM_MESSAGE>\n?(?<message>[\s\S]*?)\n?<\/SYSTEM_MESSAGE>/g;

/** What the user typed, where `text` holds agy's wrapping of a request, and `text` whole otherwise. */
function typedOrWhole(text) {
  const requests = requestsIn(text);
  return requests.length === 0 ? text : requests.join('\n');
}

const requestsIn = (text) => [...text.matchAll(USER_REQUEST)].map(({ groups }) => groups.typed);

/** The system messages agy placed in the part that holds what the user typed. */
function addedBeside({ text = '' }) {
  return requestsIn(text).length === 0 ? [] : [...text.matchAll(SYSTEM_MESSAGE)].map(({ groups }) => groups.message);
}

const responseText = (response) => [response?.output, response?.error].filter((said) => typeof said === 'string').join('\n');

/** agy's shell tool, and the longest it lets a call wait on its command before running it as a background task, in milliseconds. */
const SHELL = 'run_command';
const WAIT_MS = 10_000;
/** The least wait agy lets a call ask for, which its tool's schema names for a command meant to run in the background. */
const BACKGROUND_WAIT_MS = 500;

/**
 * The answer to a `streamGenerateContent` request, streamed as server-sent events: `decision` as a
 * candidate of the model, or as a call of the request's shell tool, `run_command`. A request that
 * offers no such tool, as a side request does, is answered with the text `OK`.
 *
 * @param {{ tools?: { functionDeclarations?: { name: string }[] }[] }} request the request's body
 * @param {{ text: string } | { shell: string, background?: true } | { refuse: string }} decision
 * @param {string} id the answer's id
 * @returns {{ status?: number, contentType: string, body: string }} `status` where it is not 200
 */
export function geminiAnswer(request, decision, id) {
  if ('refuse' in decision) return { status: 400, contentType: 'application/json', body: JSON.stringify({ error: { code: 400, message: decision.refuse, status: 'INVALID_ARGUMENT' } }) };
  const offersShell = (request.tools ?? []).some(({ functionDeclarations = [] }) => functionDeclarations.some(({ name }) => name === SHELL));
  const part = 'shell' in decision && offersShell ? { functionCall: { id: `call_${id}`, name: SHELL, args: shellArguments(decision) } } : { text: decision.text ?? 'OK' };
  const chunk = { candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 }, modelVersion: 'scripted', responseId: `resp_${id}` };
  return { contentType: 'text/event-stream', body: `data: ${JSON.stringify(chunk)}\n\n` };
}

function shellArguments({ shell, background }) {
  return { CommandLine: shell, WaitMsBeforeAsync: background ? BACKGROUND_WAIT_MS : WAIT_MS, toolSummary: 'Scripted command' };
}

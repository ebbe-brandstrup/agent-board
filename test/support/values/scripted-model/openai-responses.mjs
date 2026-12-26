/**
 * The OpenAI Responses interface, as Codex speaks it to the scripted model: the turn a request
 * carries, and the answer a decision of the script's (`script.mjs`) is written as.
 */

/** What Codex's shell tool says of a command still running once the tool has stopped waiting for it, with the id it is waited on by. */
const STILL_RUNNING = /Process running with session ID (?<id>\d+)/;

/**
 * The turn a Responses request carries: its last input item but for the context Codex adds after a prompt for a hook, read as whether it is a tool's
 * result, the id of the command that result says is still running, and its text: a tool result's
 * output, or the text of a message of the user's side, so a wake is read wherever it is shown.
 *
 * @param {{ input: string | object[] }} request the request's body
 * @returns {{ carriesToolResult: boolean, running?: number, text: string }}
 * @throws {Error} where the request holds no input
 */
export function responsesTurn(request) {
  const input = typeof request.input === 'string' ? [{ type: 'message', role: 'user', content: request.input }] : request.input;
  const last = input.findLast((item) => !isAddedContext(item));
  if (last === undefined) throw new Error('a Responses request holds an input');
  if (/_output$/.test(last.type)) {
    const output = outputText(last.output);
    const running = STILL_RUNNING.exec(output)?.groups.id;
    return { carriesToolResult: true, ...(running === undefined ? {} : { running: Number(running) }), text: output };
  }
  return { carriesToolResult: false, text: last.type === 'message' && last.role === 'user' ? textOf(last.content) : '' };
}

/** Whether an input item is a developer message, which is how Codex gives its model what a prompt's hook adds. */
const isAddedContext = ({ type, role }) => type === 'message' && role === 'developer';

/**
 * The answer to a Responses request, streamed as server-sent events: `decision` as an assistant
 * message, or as a call of the request's shell tool, `exec_command`, or of `write_stdin` to wait on
 * a command still running. A request that offers no such tool, as a side request does, is answered
 * with the text `OK`.
 *
 * @param {{ tools?: { name?: string }[] }} request the request's body
 * @param {{ text: string } | { shell: string } | { wait: number } | { refuse: string }} decision
 * @param {string} id the answer's id
 * @returns {{ status?: number, contentType: string, body: string }} `status` where it is not 200
 */
export function responsesAnswer(request, decision, id) {
  if ('refuse' in decision) return { status: 400, contentType: 'application/json', body: JSON.stringify({ error: { message: decision.refuse, type: 'invalid_request_error', param: null, code: null } }) };
  const call = toolCall(request, decision);
  const item = call === undefined
    ? { type: 'message', id: `msg_${id}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: decision.text ?? 'OK', annotations: [] }] }
    : { type: 'function_call', id: `fc_${id}`, call_id: `call_${id}`, status: 'completed', ...call };
  const opened = call === undefined ? { ...item, content: [] } : { ...item, arguments: '' };
  const usage = { input_tokens: 1, input_tokens_details: { cached_tokens: 0 }, output_tokens: 1, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 2 };
  const events = [
    { type: 'response.created', response: { id: `resp_${id}`, status: 'in_progress', output: [] } },
    { type: 'response.output_item.added', output_index: 0, item: opened },
    ...(call === undefined ? [{ type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: item.id, delta: item.content[0].text }] : []),
    { type: 'response.output_item.done', output_index: 0, item },
    { type: 'response.completed', response: { id: `resp_${id}`, status: 'completed', output: [item], usage } },
  ];
  return { contentType: 'text/event-stream', body: events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join('') };
}

/** The longest a call waits on its command before Codex answers that it still runs, in milliseconds. */
const WAIT_MS = 30_000;

function toolCall(request, decision) {
  const offered = new Set((request.tools ?? []).map(({ name }) => name));
  if ('shell' in decision && offered.has('exec_command')) return { name: 'exec_command', arguments: JSON.stringify({ cmd: decision.shell, yield_time_ms: WAIT_MS }) };
  if ('wait' in decision && offered.has('write_stdin')) return { name: 'write_stdin', arguments: JSON.stringify({ session_id: decision.wait, chars: '', yield_time_ms: WAIT_MS }) };
  return undefined;
}

const outputText = (output) => (typeof output === 'string' ? output : textOf(output ?? []));

function textOf(content) {
  if (typeof content === 'string') return content;
  return content.filter(({ text }) => typeof text === 'string').map(({ text }) => text).join('\n');
}

/**
 * The Anthropic Messages interface, as Claude Code and pi speak it to the scripted model: the turn a
 * request carries, and the answer a decision of the script's (`script.mjs`) is written as.
 */

/**
 * The turn a Messages request carries: the last message of the user's side, past the system
 * messages and the board's own context a harness may put after it, read as whether it holds a tool's result and its text: the
 * text of each tool result and each text part, in order, so a wake is read wherever it is shown.
 *
 * @param {{ messages: { role: string, content: string | object[] }[] }} request the request's body
 * @returns {{ carriesToolResult: boolean, text: string }}
 * @throws {Error} where the request holds no message of the user's side
 */
export function anthropicTurn(request) {
  const last = request.messages.findLast((message) => message.role !== 'system' && !isAddedContext(message));
  if (last?.role !== 'user') throw new Error('a Messages request ends with a message of the user side');
  const parts = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : last.content;
  return {
    carriesToolResult: parts.some(({ type }) => type === 'tool_result'),
    text: parts.map(textOfPart).filter((text) => text !== undefined).join('\n'),
  };
}

/** Whether a message is what the board's door tells an agent beside its prompt, which pi gives its model as a message of the user's side, told from a prompt by its words alone. */
const isAddedContext = ({ content }) => Array.isArray(content) && content.length === 1 && /^agent-board keeps \S+'s conversations with you/.test(content[0].text ?? '');

/** The text of a message's part: a text part's own, and a tool result's, whether given whole or as parts; none for any other. */
function textOfPart(part) {
  if (part.type === 'text') return part.text;
  if (part.type !== 'tool_result') return undefined;
  if (typeof part.content === 'string') return part.content;
  return (part.content ?? []).filter(({ type }) => type === 'text').map(({ text }) => text).join('\n');
}

/**
 * The answer to a Messages request: `decision` as an assistant message, streamed as server-sent
 * events where the request asks for a stream. A shell call goes to the request's tool named `Bash`
 * or `bash`; a request that offers no such tool, as a harness's side requests do, is answered with
 * the text `OK`.
 *
 * @param {{ model: string, stream?: boolean, tools?: { name: string }[] }} request the request's body
 * @param {{ text: string } | { shell: string } | { refuse: string }} decision
 * @param {string} id the answer's id
 * @returns {{ status?: number, contentType: string, body: string }} `status` where it is not 200
 */
export function anthropicAnswer(request, decision, id) {
  if ('refuse' in decision) return { status: 400, contentType: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: decision.refuse } }) };
  const shell = 'shell' in decision ? (request.tools ?? []).find(({ name }) => /^bash$/i.test(name)) : undefined;
  const block = shell ? { type: 'tool_use', id: `toolu_${id}`, name: shell.name, input: { command: decision.shell, description: 'scripted' } } : { type: 'text', text: decision.text ?? 'OK' };
  const stopReason = shell ? 'tool_use' : 'end_turn';
  const usage = { input_tokens: 1, output_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const message = { id: `msg_${id}`, type: 'message', role: 'assistant', model: request.model, stop_sequence: null, usage };
  if (!request.stream) return { contentType: 'application/json', body: JSON.stringify({ ...message, content: [block], stop_reason: stopReason }) };
  return { contentType: 'text/event-stream', body: streamed(message, block, stopReason) };
}

function streamed(message, block, stopReason) {
  const opened = block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
  const delta = block.type === 'tool_use' ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text };
  return [
    ['message_start', { message: { ...message, content: [], stop_reason: null } }],
    ['content_block_start', { index: 0, content_block: opened }],
    ['content_block_delta', { index: 0, delta }],
    ['content_block_stop', { index: 0 }],
    ['message_delta', { delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 1 } }],
    ['message_stop', {}],
  ].map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`).join('');
}

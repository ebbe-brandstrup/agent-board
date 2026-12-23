import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { frameShown } from './support/values/frames.mjs';
import { anthropicAnswer, anthropicTurn } from './support/values/scripted-model/anthropic.mjs';
import { responsesAnswer, responsesTurn } from './support/values/scripted-model/openai-responses.mjs';
import { answerTo, failTurn, heldToolRuns, holdUntil, leftUnanswered } from './support/values/scripted-model/script.mjs';

const POSTED = { id: '01JDQ0000000000000000R0001', thread: '01JDQ0000000000000000R0002' };
const FRAME = frameShown(POSTED, { from: 'run/builder', text: 'your turn', verifiedBy: 'os-user' });
const REPLY = { board: '/tmp/door/board.mjs', as: 'run/critic' };

describe('the scripted model answers a turn by its script', () => {
  test('a turn carrying a tool result ends with DONE, whatever its text asks', () => {
    assert.deepEqual(answerTo({ carriesToolResult: true, text: holdUntil('/tmp/x') }, { reply: REPLY }), { text: 'DONE' });
  });

  test('a turn carrying the result of a command still running waits on it again, so a held turn stays held', () => {
    assert.deepEqual(answerTo({ carriesToolResult: true, running: 4242, text: '' }, { reply: REPLY }), { wait: 4242 });
  });

  test('a turn asking to hold calls the shell with a command that first marks itself running, then ends once the file exists', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `please ${holdUntil("/tmp/it's/release")}` }), { shell: "touch '/tmp/it'\\''s/release.running' && until [ -e '/tmp/it'\\''s/release' ]; do sleep 0.1; done" });
    assert.equal(heldToolRuns("/tmp/it's/release"), "/tmp/it's/release.running");
  });

  test('a hold is refused for a file whose path has white space, which the typed text cannot carry', () => {
    assert.throws(() => holdUntil('/tmp/a b'), /no white space in its path: "\/tmp\/a b"/);
  });

  test('a turn carrying a frame of the board is replied to with board post, to its sender, as a reply to it', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `<system-reminder>\n${FRAME}\n</system-reminder>` }, { reply: REPLY }), {
      shell: `node /tmp/door/board.mjs post --from run/critic --to run/builder --reply-to ${POSTED.id} seen`,
    });
  });

  test("a turn carrying a frame whose message asks to be left unanswered is answered with text, posting no reply", () => {
    const unanswered = frameShown(POSTED, { from: 'run/builder', text: `for your notes ${leftUnanswered()}`, verifiedBy: 'os-user' });
    assert.deepEqual(answerTo({ carriesToolResult: false, text: unanswered }, { reply: REPLY }), { text: 'OK' });
  });

  test('a turn carrying a frame is answered with text where the session is given no way to post', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: FRAME }), { text: 'OK' });
  });

  test("agy's request to start the receiver runs its command line in the background", () => {
    const text = "Start the agent board's receiver now, in the background.\n\n(node /tmp/door/board-receive.mjs --harness agy)\n\nnode /tmp/door/board-receive.mjs --harness agy\n";
    assert.deepEqual(answerTo({ carriesToolResult: false, text }), { shell: 'node /tmp/door/board-receive.mjs --harness agy', background: true });
  });

  test('a turn whose text ends asking to fail is refused, and one where more follows, as a harness joins a refused prompt to the next, is answered as the rest asks', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `${holdUntil('/tmp/x')}\n\n${failTurn()}` }, { reply: REPLY }), { refuse: 'the scripted model refuses this request' });
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `${failTurn()}\n\nhello` }, { reply: REPLY }), { text: 'OK' });
  });

  test('any other turn is answered with OK', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: 'hello' }, { reply: REPLY }), { text: 'OK' });
  });
});

describe('the Messages interface', () => {
  const user = (content) => ({ role: 'user', content });

  test("a request's turn is its last message of the user side, past the system messages after it", () => {
    const request = { messages: [user('first'), { role: 'assistant', content: 'OK' }, user([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), { role: 'system', content: 'reminder' }] };
    assert.deepEqual(anthropicTurn(request), { carriesToolResult: false, text: 'a\nb' });
  });

  test('a turn whose message holds a tool result carries it, with the text beside it', () => {
    const request = { messages: [user([{ type: 'tool_result', tool_use_id: 't1', content: 'done' }, { type: 'text', text: 'note' }])] };
    assert.deepEqual(anthropicTurn(request), { carriesToolResult: true, text: 'note' });
  });

  test('a turn given as a string is its text', () => {
    assert.deepEqual(anthropicTurn({ messages: [user('hello')] }), { carriesToolResult: false, text: 'hello' });
  });

  test('a request that does not end with the user side is refused', () => {
    assert.throws(() => anthropicTurn({ messages: [user('hi'), { role: 'assistant', content: 'OK' }] }), /ends with a message of the user side/);
  });

  test('text is answered as one message, whole where no stream is asked for', () => {
    const { contentType, body } = anthropicAnswer({ model: 'scripted' }, { text: 'OK' }, '7');
    assert.equal(contentType, 'application/json');
    const message = JSON.parse(body);
    assert.deepEqual([message.id, message.role, message.content, message.stop_reason], ['msg_7', 'assistant', [{ type: 'text', text: 'OK' }], 'end_turn']);
  });

  test('a shell call is streamed as a call of the Bash tool, its input whole once the deltas are joined', () => {
    const request = { model: 'scripted', stream: true, tools: [{ name: 'Read' }, { name: 'Bash' }] };
    const { contentType, body } = anthropicAnswer(request, { shell: 'echo hi' }, '3');
    assert.equal(contentType, 'text/event-stream');
    const events = body.trim().split('\n\n').map((block) => {
      const [event, data] = block.split('\n');
      return { event: event.replace('event: ', ''), data: JSON.parse(data.replace('data: ', '')) };
    });
    assert.deepEqual(events.map(({ event }) => event), ['message_start', 'content_block_start', 'content_block_delta', 'content_block_stop', 'message_delta', 'message_stop']);
    assert.deepEqual(events.map(({ event, data }) => data.type === event), events.map(() => true));
    const [, start, delta, , end] = events.map(({ data }) => data);
    assert.deepEqual([start.content_block.type, start.content_block.name, start.content_block.id], ['tool_use', 'Bash', 'toolu_3']);
    assert.equal(JSON.parse(delta.delta.partial_json).command, 'echo hi');
    assert.equal(end.delta.stop_reason, 'tool_use');
  });

  test('a shell call asked of a request that offers no shell, as a side request, is answered with text', () => {
    const message = JSON.parse(anthropicAnswer({ model: 'scripted', tools: [] }, { shell: 'echo hi' }, '1').body);
    assert.deepEqual([message.content, message.stop_reason], [[{ type: 'text', text: 'OK' }], 'end_turn']);
  });

  test('a refusal is answered with status 400 and the Messages error of an invalid request', () => {
    const { status, contentType, body } = anthropicAnswer({ model: 'scripted', stream: true }, { refuse: 'no' }, '1');
    assert.deepEqual([status, contentType, JSON.parse(body)], [400, 'application/json', { type: 'error', error: { type: 'invalid_request_error', message: 'no' } }]);
  });
});

describe('the Responses interface', () => {
  const said = (text) => ({ type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
  const result = (output) => ({ type: 'function_call_output', call_id: 'call_1', output });
  const eventsOf = (body) => body.trim().split('\n\n').map((block) => JSON.parse(block.split('\n')[1].replace('data: ', '')));

  test("a request's turn is its last input, as the text of the user's message", () => {
    const request = { input: [said('context'), { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'OK' }] }, said('hello')] };
    assert.deepEqual(responsesTurn(request), { carriesToolResult: false, text: 'hello' });
  });

  test("a turn whose last input is a tool's output carries a tool result, and names the command it says still runs", () => {
    assert.deepEqual(responsesTurn({ input: [said('hold'), result('Chunk ID: a\nProcess exited with code 0\n')] }), { carriesToolResult: true, text: '' });
    assert.deepEqual(responsesTurn({ input: [said('hold'), result('Wall time: 30.0 seconds\nProcess running with session ID 66488\n')] }), { carriesToolResult: true, running: 66488, text: '' });
  });

  test('a request given as a string is a turn of that text', () => {
    assert.deepEqual(responsesTurn({ input: 'hello' }), { carriesToolResult: false, text: 'hello' });
  });

  test('a request with no input is refused', () => {
    assert.throws(() => responsesTurn({ input: [] }), /holds an input/);
  });

  test('text is streamed as one assistant message, completed', () => {
    const { contentType, body } = responsesAnswer({ tools: [] }, { text: 'OK' }, '7');
    assert.equal(contentType, 'text/event-stream');
    const events = eventsOf(body);
    assert.deepEqual(events.map(({ type }) => type), ['response.created', 'response.output_item.added', 'response.output_text.delta', 'response.output_item.done', 'response.completed']);
    assert.deepEqual(events.at(-1).response.output, [{ type: 'message', id: 'msg_7', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'OK', annotations: [] }] }]);
  });

  test('a shell call is a call of exec_command, and a wait a call of write_stdin on the running command, each waiting thirty seconds', () => {
    const request = { tools: [{ name: 'exec_command' }, { name: 'write_stdin' }] };
    const [shell] = eventsOf(responsesAnswer(request, { shell: 'echo hi' }, '3').body).at(-1).response.output;
    assert.deepEqual([shell.type, shell.name, shell.call_id, JSON.parse(shell.arguments)], ['function_call', 'exec_command', 'call_3', { cmd: 'echo hi', yield_time_ms: 30000 }]);
    const [wait] = eventsOf(responsesAnswer(request, { wait: 66488 }, '4').body).at(-1).response.output;
    assert.deepEqual([wait.name, JSON.parse(wait.arguments)], ['write_stdin', { session_id: 66488, chars: '', yield_time_ms: 30000 }]);
  });

  test('a shell call asked of a request that offers no shell, as a side request, is answered with text', () => {
    const [answer] = eventsOf(responsesAnswer({ tools: [] }, { shell: 'echo hi' }, '1').body).at(-1).response.output;
    assert.deepEqual([answer.type, answer.content[0].text], ['message', 'OK']);
  });

  test('a refusal is answered with status 400 and the Responses error of an invalid request', () => {
    const { status, contentType, body } = responsesAnswer({ tools: [] }, { refuse: 'no' }, '1');
    assert.deepEqual([status, contentType, JSON.parse(body)], [400, 'application/json', { error: { message: 'no', type: 'invalid_request_error', param: null, code: null } }]);
  });
});

import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { frameShown } from './support/values/frames.mjs';
import { anthropicAnswer, anthropicTurn } from './support/values/scripted-model/anthropic.mjs';
import { answerTo, holdUntil } from './support/values/scripted-model/script.mjs';

const POSTED = { id: '01JDQ0000000000000000R0001', thread: '01JDQ0000000000000000R0002' };
const FRAME = frameShown(POSTED, { from: 'run/builder', text: 'your turn', verifiedBy: 'os-user' });
const REPLY = { board: '/tmp/door/board.mjs', as: 'run/critic' };

describe('the scripted model answers a turn by its script', () => {
  test('a turn carrying a tool result ends with DONE, whatever its text asks', () => {
    assert.deepEqual(answerTo({ carriesToolResult: true, text: holdUntil('/tmp/x') }, { reply: REPLY }), { text: 'DONE' });
  });

  test('a turn asking to hold calls the shell with a command that ends once the file exists', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `please ${holdUntil("/tmp/it's/release")}` }), { shell: "until [ -e '/tmp/it'\\''s/release' ]; do sleep 0.1; done" });
  });

  test('a hold is refused for a file whose path has white space, which the typed text cannot carry', () => {
    assert.throws(() => holdUntil('/tmp/a b'), /no white space in its path: "\/tmp\/a b"/);
  });

  test('a turn carrying a frame of the board is replied to with board post, to its sender, as a reply to it', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `<system-reminder>\n${FRAME}\n</system-reminder>` }, { reply: REPLY }), {
      shell: `node /tmp/door/board.mjs post --from run/critic --to run/builder --reply-to ${POSTED.id} seen`,
    });
  });

  test('a turn carrying a frame is answered with text where the session is given no way to post', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: FRAME }), { text: 'OK' });
  });

  test("agy's request to start the receiver runs its command line in the background", () => {
    const text = "Start the agent board's receiver now, in the background.\n\n(node /tmp/door/board-receive.mjs --harness agy)\n\nnode /tmp/door/board-receive.mjs --harness agy\n";
    assert.deepEqual(answerTo({ carriesToolResult: false, text }), { shell: 'node /tmp/door/board-receive.mjs --harness agy', background: true });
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
});

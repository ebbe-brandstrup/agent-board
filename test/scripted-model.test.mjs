import { describe, test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { frameShown } from './support/values/frames.mjs';
import { anthropicAnswer, anthropicTurn } from './support/values/scripted-model/anthropic.mjs';
import { responsesAnswer, responsesTurn } from './support/values/scripted-model/openai-responses.mjs';
import { geminiAnswer, geminiTurn } from './support/values/scripted-model/gemini.mjs';
import { answerTo, failTurn, filedUnder, heldToolRuns, holdUntil, leftUnanswered, runCommand } from './support/values/scripted-model/script.mjs';
import { handedPerRun, shownIn, timesHanded, whereShown } from './support/values/scripted-model/hand-overs.mjs';
import { EMPTY_TURN_RECORD } from '../src/turn-record.mjs';
import { noteBesidePrompt } from '../src/turn-note.mjs';

const POSTED = { id: '01JDQ0000000000000000R0001', thread: '01JDQ0000000000000000R0002' };
const FRAME = frameShown(POSTED, { from: 'run/builder', text: 'your turn', verifiedBy: 'os-user' });
const REPLY = { board: '/tmp/door/board.mjs', as: 'run/critic' };

describe('the scripted model answers a turn by its script', () => {
  test('a turn carrying a tool result ends with DONE, whatever a case typed', () => {
    assert.deepEqual(answerTo({ carriesToolResult: true, text: holdUntil('/tmp/x') }, { reply: REPLY }), { text: 'DONE' });
  });

  test("a turn carrying a tool result whose text is a frame of the board, as agy shows a background command's end beside it, is replied to", () => {
    assert.deepEqual(answerTo({ carriesToolResult: true, text: `Command exited with code 0.\n${FRAME}` }, { reply: REPLY }), {
      shell: `node /tmp/door/board.mjs post --from run/critic --to run/builder --reply-to ${POSTED.id} seen`,
    });
    const unanswered = frameShown(POSTED, { from: 'run/builder', text: leftUnanswered(), verifiedBy: 'os-user' });
    assert.deepEqual(answerTo({ carriesToolResult: true, text: unanswered }, { reply: REPLY }), { text: 'DONE' });
    assert.deepEqual(answerTo({ carriesToolResult: true, text: FRAME }), { text: 'DONE' });
  });

  test('a turn carrying the result of a command still running waits on it again, so a held turn stays held', () => {
    assert.deepEqual(answerTo({ carriesToolResult: true, running: 4242, text: '' }, { reply: REPLY }), { wait: 4242 });
  });

  test('a turn asking to hold calls the shell with a command that first marks itself running, then ends once the file exists', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `please ${holdUntil("/tmp/it's/release")}` }), { shell: "touch '/tmp/it'\\''s/release.running' && until [ -e '/tmp/it'\\''s/release' ]; do sleep 0.1; done" });
    assert.equal(heldToolRuns("/tmp/it's/release"), "/tmp/it's/release.running");
  });

  test("a turn holding more than one ask to hold, as a turn's text after a compaction was seen holding an earlier ask before the new one, holds on the last", () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `summary: ${holdUntil('/tmp/earlier')}\n${holdUntil('/tmp/latest')}` }), { shell: 'touch /tmp/latest.running && until [ -e /tmp/latest ]; do sleep 0.1; done' });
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

  test("S4 agy's request to start the receiver beside a tool's result starts it, where no frame there is to be replied to", () => {
    const added = "Start the agent board's receiver now, in the background.\n\nnode receive.mjs\n";
    const starts = { shell: 'node receive.mjs', background: true };
    assert.deepEqual(answerTo({ carriesToolResult: true, text: '{"posted":true}', added }, { reply: REPLY }), starts);
    const unanswered = frameShown(POSTED, { from: 'run/builder', text: leftUnanswered(), verifiedBy: 'os-user' });
    assert.deepEqual(answerTo({ carriesToolResult: true, text: unanswered, added }, { reply: REPLY }), starts);
    assert.deepEqual(answerTo({ carriesToolResult: true, text: FRAME, added }, { reply: REPLY }), { shell: `node /tmp/door/board.mjs post --from run/critic --to run/builder --reply-to ${POSTED.id} seen` });
  });

  test('a turn asking to run a command runs the decoded shell command verbatim, newlines and quotes included', () => {
    const cmd = `node '/tmp/door/board.mjs' post --from run/critic --to run/builder 'a; $(echo x) "q"'\ntouch /tmp/x`;
    assert.deepEqual(answerTo({ carriesToolResult: false, text: runCommand(cmd) }), { shell: cmd });
  });

  test('a turn whose text ends asking to fail is refused, and one where more follows, as a harness joins a refused prompt to the next, is answered as the rest asks', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `${holdUntil('/tmp/x')}\n\n${failTurn()}` }, { reply: REPLY }), { refuse: 'the scripted model refuses this request' });
    assert.deepEqual(answerTo({ carriesToolResult: false, text: `${failTurn()}\n\nhello` }, { reply: REPLY }), { text: 'OK' });
  });

  test('a turn that says which ask it is for has the model say so with board ask, as the member the session is', () => {
    assert.deepEqual(answerTo({ carriesToolResult: false, text: filedUnder('01JDQ0000000000000000R0002') }, { reply: REPLY }), { shell: 'node /tmp/door/board.mjs ask 01JDQ0000000000000000R0002 --as run/critic' });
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

  test("a turn whose message holds a tool result carries it, its text the result's text and the text beside it, so a wake shown in either is read", () => {
    const request = { messages: [user([{ type: 'tool_result', tool_use_id: 't1', content: 'done' }, { type: 'text', text: 'note' }])] };
    assert.deepEqual(anthropicTurn(request), { carriesToolResult: true, text: 'done\nnote' });
    const inParts = { messages: [user([{ type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: FRAME }, { type: 'image', source: {} }] }])] };
    assert.deepEqual(anthropicTurn(inParts), { carriesToolResult: true, text: FRAME });
  });

  test("what the board tells an agent beside its prompt, which pi gives as a message of the user's side after it, is no turn's text", () => {
    const told = noteBesidePrompt(EMPTY_TURN_RECORD, { prompts: [{ id: 'm1', text: 'hello' }], member: 'run/critic', owner: 'owner' });
    assert.deepEqual(anthropicTurn({ messages: [user([{ type: 'text', text: 'hello' }]), user([{ type: 'text', text: told }])] }), { carriesToolResult: false, text: 'hello' });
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

  test("the context a hook adds after a prompt, a developer message, is no turn's text", () => {
    const added = { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'the id of your prompt' }] };
    assert.deepEqual(responsesTurn({ input: [said('hello'), added] }), { carriesToolResult: false, text: 'hello' });
  });

  test("a turn whose last input is a tool's output carries a tool result, its text the output's, and names the command it says still runs", () => {
    assert.deepEqual(responsesTurn({ input: [said('hold'), result('Chunk ID: a\nProcess exited with code 0\n')] }), { carriesToolResult: true, text: 'Chunk ID: a\nProcess exited with code 0\n' });
    assert.deepEqual(responsesTurn({ input: [said('hold'), result('Wall time: 30.0 seconds\nProcess running with session ID 66488\n')] }), { carriesToolResult: true, running: 66488, text: 'Wall time: 30.0 seconds\nProcess running with session ID 66488\n' });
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

describe('the Gemini interface', () => {
  const said = (text) => ({ role: 'user', parts: [{ text }] });
  const result = (response) => ({ role: 'model', parts: [{ functionResponse: { id: 'c1', name: 'run_command', response } }] });
  const call = { role: 'model', parts: [{ functionCall: { id: 'c1', name: 'run_command', args: {} } }] };
  const chunksOf = (body) => body.trim().split('\n\n').map((block) => JSON.parse(block.replace('data: ', '')));
  const AGY_TOOLS = [{ functionDeclarations: [{ name: 'read_file' }, { name: 'run_command' }] }];

  test('what a hook had agy tell the model beside a prompt is kept apart from its text, so an ask it quotes is not taken for one, and the receiver it asks for is started', () => {
    const added = 'The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\nThe following system message was injected by a PreInvocation hook:\nthe id of your prompt\n</SYSTEM_MESSAGE>';
    assert.deepEqual(geminiTurn({ contents: [{ role: 'user', parts: [{ text: 'hello' }] }, { role: 'user', parts: [{ text: added }] }] }), { carriesToolResult: false, text: 'hello', added });
    assert.deepEqual(answerTo({ carriesToolResult: false, text: 'hello', added: `- m1 "${holdUntil('/tmp/x')}"` }), { text: 'OK' });
    assert.deepEqual(answerTo({ carriesToolResult: false, text: 'hello', added: "Start the agent board's receiver now.\n\nnode receive.mjs\n" }), { shell: 'node receive.mjs', background: true });
  });

  test("a request's turn is its last content, as the text of its parts", () => {
    const request = { contents: [said('first'), { role: 'model', parts: [{ text: 'OK' }] }, { role: 'user', parts: [{ text: 'a' }, { text: 'b' }] }] };
    assert.deepEqual(geminiTurn(request), { carriesToolResult: false, text: 'a\nb' });
  });

  test("a turn whose last content is a tool's response carries a tool result, with the output agy put in it as its text", () => {
    const shown = `Tool is running as a background task with task id: s/task-14\n\n<SYSTEM_MESSAGE>\n${FRAME}\n</SYSTEM_MESSAGE>`;
    assert.deepEqual(geminiTurn({ contents: [said('hold'), call, result({ output: shown })] }), { carriesToolResult: true, text: shown });
    assert.deepEqual(geminiTurn({ contents: [said('hold'), call, result({ error: 'invalid arguments' })] }), { carriesToolResult: true, text: 'invalid arguments' });
  });

  test("a typed prompt is read as the user's request alone, past what agy adds around it, so a turn asking to fail ends with that ask", () => {
    const typed = `<USER_REQUEST>\n${failTurn()}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is: 2026-12-23T16:15:46+01:00.\n</ADDITIONAL_METADATA>\n<USER_SETTINGS_CHANGE>\nThe user changed setting.\n</USER_SETTINGS_CHANGE>`;
    assert.deepEqual(geminiTurn({ contents: [said(typed)] }), { carriesToolResult: false, text: failTurn() });
    assert.deepEqual(answerTo(geminiTurn({ contents: [said(typed)] })), { refuse: 'the scripted model refuses this request' });
  });

  test("hook system messages agy places in a typed prompt's own part are kept apart from the user's request, so the receiver instruction is read and FAIL-TURN at the end still refuses", () => {
    const instruction = "Start the agent board's receiver now, in the background.\n\nnode /tmp/door/board-receive.mjs --harness agy\n";
    const withHello = `<SYSTEM_MESSAGE>\n${instruction}</SYSTEM_MESSAGE>\n<USER_REQUEST>\nhello\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\ntime\n</ADDITIONAL_METADATA>`;
    assert.deepEqual(geminiTurn({ contents: [said(withHello)] }), { carriesToolResult: false, text: 'hello', added: instruction.trimEnd() });
    assert.deepEqual(answerTo(geminiTurn({ contents: [said(withHello)] })), { shell: 'node /tmp/door/board-receive.mjs --harness agy', background: true });
    const withFail = `<SYSTEM_MESSAGE>\n${instruction}</SYSTEM_MESSAGE>\n<USER_REQUEST>\n${failTurn()}\n</USER_REQUEST>`;
    assert.deepEqual(answerTo(geminiTurn({ contents: [said(withFail)] })), { refuse: 'the scripted model refuses this request' });
  });

  test("a turn is all the request shows after the model's last answer, as a wake agy put in a canceled tool's response before the next prompt", () => {
    const request = { contents: [said('<USER_REQUEST>\nhold\n</USER_REQUEST>'), call, result({ error: `Tool execution was canceled\n\n${FRAME}` }), said('<USER_REQUEST>\nhello again\n</USER_REQUEST>')] };
    assert.deepEqual(geminiTurn(request), { carriesToolResult: false, text: `Tool execution was canceled\n\n${FRAME}\nhello again` });
    assert.deepEqual(answerTo(geminiTurn(request), { reply: REPLY }), { shell: `node /tmp/door/board.mjs post --from run/critic --to run/builder --reply-to ${POSTED.id} seen` });
  });

  test('a request with no contents is refused', () => {
    assert.throws(() => geminiTurn({ contents: [] }), /holds a content/);
  });

  test('text is streamed as one candidate of the model, stopped', () => {
    const { status, contentType, body } = geminiAnswer({ tools: AGY_TOOLS }, { text: 'OK' }, '7');
    assert.deepEqual([status, contentType], [undefined, 'text/event-stream']);
    const [chunk] = chunksOf(body);
    assert.deepEqual(chunk.candidates[0].content, { role: 'model', parts: [{ text: 'OK' }] });
    assert.equal(chunk.candidates[0].finishReason, 'STOP');
  });

  test("a shell call is a call of run_command with the arguments its schema requires, waiting ten seconds, or half a second where it runs in the background", () => {
    const call = (decision) => chunksOf(geminiAnswer({ tools: AGY_TOOLS }, decision, '3').body)[0].candidates[0].content.parts[0].functionCall;
    assert.deepEqual(call({ shell: 'echo hi' }), { id: 'call_3', name: 'run_command', args: { CommandLine: 'echo hi', WaitMsBeforeAsync: 10000, toolSummary: 'Scripted command' } });
    assert.deepEqual(call({ shell: 'node receive.mjs', background: true }).args, { CommandLine: 'node receive.mjs', WaitMsBeforeAsync: 500, toolSummary: 'Scripted command' });
  });

  test('a shell call asked of a request that offers no run_command, as a side request, is answered with text', () => {
    const [chunk] = chunksOf(geminiAnswer({}, { shell: 'echo hi' }, '1').body);
    assert.deepEqual(chunk.candidates[0].content.parts, [{ text: 'OK' }]);
  });

  test('a refusal is answered with status 400 and the Gemini error of an invalid argument', () => {
    const { status, contentType, body } = geminiAnswer({ tools: AGY_TOOLS }, { refuse: 'no' }, '1');
    assert.deepEqual([status, contentType, JSON.parse(body)], [400, 'application/json', { error: { code: 400, message: 'no', status: 'INVALID_ARGUMENT' } }]);
  });
});

describe('how often the board handed a message to the model', () => {
  const asked = (ids, offersTools = true) => ({ offersTools, ids });
  const taken = (at) => ({ at, savedUnsent: false });
  const ID = POSTED.id;

  test('a frame standing once in the conversation is handed once, however many requests carry that conversation, as one repeated after an abort', () => {
    assert.equal(timesHanded([asked([]), asked([ID]), asked([ID]), asked([ID, 'another'])], ID), 1);
  });

  test('a frame standing twice in one conversation was handed twice', () => {
    assert.equal(timesHanded([asked([]), asked([ID, ID])], ID), 2);
  });

  test('a frame handed again after a compaction dropped it was handed twice, and one a compaction kept was handed once', () => {
    assert.equal(timesHanded([asked([ID]), asked([]), asked([ID])], ID), 2);
    assert.equal(timesHanded([asked([ID]), asked([ID]), asked([ID])], ID), 1);
  });

  test("a harness's side request, which offers no tool and carries a conversation of its own, does not count", () => {
    assert.equal(timesHanded([asked([ID]), asked([], false), asked([ID])], ID), 1);
  });

  test("each run is counted the frames its own requests newly show, against the conversation the run before last showed, so a conversation a run takes up is not its hand-over", () => {
    const requests = [asked([]), asked([ID]), asked([ID]), asked([ID, ID]), asked([ID, ID])];
    assert.deepEqual(handedPerRun(requests, ID, [taken(3)]), [1, 1]);
    assert.deepEqual(handedPerRun([asked([ID]), asked([ID]), asked([ID])], ID, [taken(1)]), [1, 0]);
    assert.deepEqual(handedPerRun([asked([]), asked([ID]), asked([ID, ID, ID])], ID, [taken(2)]), [1, 2]);
  });

  test("a run taking up a conversation its harness saved with what the run before handed and never sent counts one of that message its first request shows for the run before, and every further one for itself", () => {
    const savedUnsent = { at: 1, savedUnsent: true };
    assert.deepEqual(handedPerRun([asked([]), asked([ID, ID])], ID, [savedUnsent]), [1, 1]);
    assert.deepEqual(handedPerRun([asked([]), asked([ID, ID]), asked([ID, ID, ID])], ID, [savedUnsent]), [1, 2]);
    assert.deepEqual(handedPerRun([asked([]), asked([ID, ID, ID])], ID, [savedUnsent]), [1, 2]);
    assert.deepEqual(handedPerRun([asked([ID]), asked([ID, ID])], ID, [savedUnsent]), [2, 0]);
    assert.deepEqual(handedPerRun([asked([]), asked([]), asked([ID, ID])], ID, [savedUnsent]), [0, 2], 'a rise after the first request of the run taking up is its own');
  });

  test('a run taking up a conversation saved with nothing unsent counts every frame its requests newly show for itself', () => {
    assert.deepEqual(handedPerRun([asked([]), asked([ID, ID])], ID, [taken(1)]), [0, 2]);
  });

  test('a run whose requests start after the last gets the count of none, and side requests stay uncounted in every run', () => {
    assert.deepEqual(handedPerRun([asked([ID]), asked([ID], false)], ID, [taken(2)]), [1, 0]);
    assert.equal(handedPerRun([asked([]), asked([ID])], ID, []).length, 1);
  });

  test('a frame no request carried was not handed', () => {
    assert.equal(timesHanded([asked(['another'])], ID), 0);
  });

  test('a frame standing twice in a request, as a wake handed again within a run puts it, is shown twice', () => {
    const request = { tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: FRAME }, { role: 'assistant', content: 'OK' }, { role: 'user', content: `${FRAME}\n${FRAME}` }] };
    assert.deepEqual(shownIn(request).ids, [ID, ID, ID]);
  });

  test("what a request shows is every text it holds, wherever its interface puts it, so a frame anywhere in the conversation is found", () => {
    const request = { tools: [{ name: 'Bash' }], messages: [{ role: 'user', content: [{ type: 'text', text: FRAME }] }, { role: 'assistant', content: 'OK' }, { role: 'user', content: 'go on' }] };
    assert.deepEqual(shownIn(request), { offersTools: true, ids: [ID] });
    assert.deepEqual(shownIn({ contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }), { offersTools: false, ids: [] });
  });
});

test("where a message's frame stands in a request is each text holding it, by its path, with the text before each time it stands there", () => {
  const request = { contents: [{ parts: [{ text: 'a prompt' }] }, { parts: [{ text: `tool said:\n${FRAME}` }, { text: `first\n${FRAME}then\n${FRAME}` }] }] };
  assert.deepEqual(whereShown(request, POSTED.id), [
    { path: 'contents.1.parts.0.text', before: 'tool said:\n' },
    { path: 'contents.1.parts.1.text', before: 'first\n' },
    { path: 'contents.1.parts.1.text', before: `first\n${FRAME}then\n`.slice(-200) },
  ]);
  assert.deepEqual(whereShown(request, '01JDQ0000000000000000R0009'), []);
});

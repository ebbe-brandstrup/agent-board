import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { filing } from '../src/filing.mjs';
import { MAX_FIELDS } from '../src/post-fields.mjs';

/** A turn with nothing in it, in a session the owner has written to, and what a case sets over it. */
const turn = (given) => ({ asked: [], declared: [], said: {}, latest: {}, reply: { text: 'done', ids: ['r1', 'r2', 'r3', 'r4'] }, othersHandedOver: false, ownerKnown: true, ...given });
const declared = (...texts) => texts.map((text) => ({ text }));
const typed = (...ids) => ids.map((id) => ({ id, text: `text of ${id}` }));
const handed = (id, thread, answered = false) => ({ id, thread, answered });

/** What a turn posts, each as `<id> in <thread> [to <replied>] <mark>`. */
const posts = (given) => filing(turn(given)).posts.map(({ id, thread, replyTo, filedBy }) => `${id} in ${thread}${replyTo === undefined ? '' : ` to ${replyTo}`} ${filedBy}`);

test('A40: one prompt and its reply are a thread the prompt heads', () => {
  assert.deepEqual(filing(turn({ asked: typed('m1') })).posts, [
    { id: 'm1', from: 'owner', thread: 'm1', text: 'text of m1', filedBy: 'default' },
    { id: 'r1', from: 'agent', thread: 'm1', replyTo: 'm1', text: 'done', filedBy: 'default' },
  ]);
});

const cases = {
  'A40: three prompts in one turn are one ask, answered at its latest': [
    { asked: typed('m1', 'm2', 'm3') },
    ['m1 in m1 default', 'm2 in m1 default', 'm3 in m1 default', 'r1 in m1 to m3 default']],
  'A40: a prompt in a turn whose reply the agent says answers an earlier ask joins that ask': [
    { asked: typed('m3'), said: { reply: ['A'] }, latest: { A: 'm2' } },
    ['m3 in A agent', 'r1 in A to m3 agent']],
  'A40: a message the agent gives an ask of its own heads it, and the reply goes to each ask the agent names': [
    { asked: typed('m1', 'm2'), said: { messages: { m2: 'new' }, reply: ['m1', 'm2'] } },
    ['m1 in m1 agent', 'm2 in m2 agent', 'r1 in m1 to m1 agent', 'r2 in m2 to m2 agent']],
  'A40: a message the agent gives an ask of its own, with nothing said of the reply, leaves the others one ask and answers both': [
    { asked: typed('m1', 'm2', 'm3'), said: { messages: { m2: 'new' } } },
    ['m1 in m1 default', 'm2 in m2 agent', 'm3 in m1 default', 'r1 in m1 to m3 default', 'r2 in m2 to m2 default']],
  'a message the agent files into an earlier ask goes there, and the rest are a new one': [
    { asked: typed('m1', 'm2'), said: { messages: { m1: 'A' } } },
    ['m2 in m2 default', 'm1 in A agent', 'r1 in A to m1 default', 'r2 in m2 to m2 default']],
  'an ask named twice gets the reply once': [
    { asked: typed('m1'), said: { reply: ['A', 'A'] } },
    ['m1 in A agent', 'r1 in A to m1 agent']],
  'a reply the agent says starts a new ask joins the prompts it has not filed elsewhere': [
    { asked: typed('m1', 'm2'), said: { reply: ['new'] } },
    ['m1 in m1 agent', 'm2 in m1 agent', 'r1 in m1 to m2 agent']],
  'a prompt given an ask of its own is answered there by a reply the agent says starts a new ask': [
    { asked: typed('m1'), said: { messages: { m1: 'new' }, reply: ['new'] } },
    ['m1 in m1 agent', 'r1 in m1 to m1 agent']],
  'a reply the agent says starts a new ask goes to each new ask the turn opened': [
    { asked: typed('m1', 'm2'), said: { messages: { m2: 'new' }, reply: ['new'] } },
    ['m1 in m1 agent', 'm2 in m2 agent', 'r1 in m1 to m1 agent', 'r2 in m2 to m2 agent']],
  'a reply for an earlier ask and a new one, where every prompt joins the earlier, heads the new one itself': [
    { asked: typed('m1'), said: { reply: ['A', 'new'] } },
    ['m1 in A agent', 'r1 in A to m1 agent', 'r2 in r2 agent']],
  'an ask named by a prompt filed into an earlier ask is that earlier ask': [
    { asked: typed('m1', 'm2'), said: { messages: { m1: 'A' }, reply: ['m1'] } },
    ['m1 in A agent', 'm2 in A agent', 'r1 in A to m2 agent']],
  'a reply in an ask with both a prompt and a message from a reader answers the later, the message from the reader': [
    { asked: [...typed('m1'), handed('h1', 'A')], said: { messages: { m1: 'A' } } },
    ['m1 in A agent', 'r1 in A to h1 default']],
  'a reply in an ask with both a prompt and a message from a reader answers the later, the prompt': [
    { asked: [handed('h1', 'A', true), ...typed('m1')], said: { messages: { m1: 'A' } } },
    ['m1 in A agent', 'r1 in A to m1 default']],
  'a reply the agent says starts a new ask, in a turn with no prompt, heads it': [
    { said: { reply: ['new'] } },
    ['r1 in r1 agent']],
  'an ask named by a later prompt of the turn is headed by that prompt, posted before the one that joins it': [
    { asked: typed('m1', 'm2'), said: { reply: ['m2'] } },
    ['m2 in m2 agent', 'm1 in m2 agent', 'r1 in m2 to m2 agent']],
  'prompts the agent files into each other are one ask, headed by the first': [
    { asked: typed('m1', 'm2'), said: { messages: { m1: 'm2', m2: 'm1' } } },
    ['m1 in m1 agent', 'm2 in m1 agent', 'r1 in m1 to m2 default']],
  'A40: a message from a reader stays in its thread, posts nothing again, and is answered there': [
    { asked: [handed('h1', 'A')] },
    ['r1 in A to h1 default']],
  'a message from a reader stays in its thread when the agent files the prompts of the turn elsewhere': [
    { asked: [handed('h1', 'A'), ...typed('m1')], said: { reply: ['B'] }, latest: { B: 'b1' } },
    ['m1 in B agent', 'r1 in B to m1 agent']],
  'a prompt typed in a turn a reader’s message began is an ask of its own, and both are answered': [
    { asked: [handed('h1', 'A'), ...typed('m1')] },
    ['m1 in m1 default', 'r1 in A to h1 default', 'r2 in m1 to m1 default']],
  'A40: messages from a reader on two threads are answered each in its own, at its latest': [
    { asked: [handed('h1', 'A'), handed('h2', 'B'), handed('h3', 'A')] },
    ['r1 in A to h3 default', 'r2 in B to h2 default']],
  'A40: asks the agent answered itself get no copy of the reply': [
    { asked: [handed('h1', 'A', true), handed('h2', 'B', true)] },
    []],
  'A40: a turn filed again once its first reply is posted, and so answers, gives the next ask the reply under the same id as before': [
    { asked: [handed('h1', 'A', true), handed('h2', 'B')] },
    ['r2 in B to h2 default']],
  'an ask with a message the agent has not answered gets the reply, though a later one there is answered': [
    { asked: [handed('h1', 'A'), handed('h2', 'A', true), handed('h3', 'B', true), handed('h4', 'B', true)] },
    ['r1 in A to h2 default']],
  'an ask the agent answered itself gets the reply when the agent names it': [
    { asked: [handed('h1', 'A', true)], said: { reply: ['A'] } },
    ['r1 in A to h1 agent']],
  'A40: the reply of a turn with no message of the owner’s and nothing said heads an unfiled thread': [
    {},
    ['r1 in r1 unfiled']],
  'A40: the silent reply of a turn that held another member’s message is an aside': [
    { othersHandedOver: true },
    ['r1 in r1 aside']],
  'A40: a turn that held another member’s message and a prompt of the owner’s files his prompt and the reply as usual': [
    { asked: typed('m1'), othersHandedOver: true },
    ['m1 in m1 default', 'r1 in m1 to m1 default']],
  'an aside the agent says is for no ask is not posted': [
    { othersHandedOver: true, said: { reply: ['none'] } },
    []],
  'an aside in a session the owner has never written to is not posted': [
    { asked: typed('m1'), declared: declared('text of m1'), ownerKnown: false },
    []],
  'A40: a reply the agent says is for no ask of the owner’s is not posted': [
    { said: { reply: ['none'] } },
    []],
  'a reply to the owner’s own message is posted though the agent says it is for no ask of his': [
    { asked: typed('m1'), said: { reply: ['none'] } },
    ['m1 in m1 default', 'r1 in m1 to m1 default']],
  'a reply the agent says is for no ask and also for one goes to that one': [
    { said: { reply: ['none', 'B'] }, latest: { B: 'm2' } },
    ['r1 in B to m2 agent']],
  'the reply of a turn with no message of the owner’s goes to the ask the agent names, at its latest message': [
    { said: { reply: ['B'] }, latest: { B: 'm2' } },
    ['r1 in B to m2 agent']],
  'a session the owner has never written to posts nothing': [
    { ownerKnown: false },
    []],
  'A40: an interrupted turn posts its prompts, filed as they would have been, and no reply': [
    { asked: typed('m1', 'm2'), said: { messages: { m2: 'A' } }, reply: undefined },
    ['m1 in m1 default', 'm2 in A agent']],
  'a reply with nothing in it is not posted': [
    { asked: typed('m1'), reply: { text: ' \n', ids: ['r1'] } },
    ['m1 in m1 default']],
};

for (const [title, [given, expected]] of Object.entries(cases)) {
  test(title, () => {
    assert.deepEqual(posts(given), expected);
  });
}

test('a declared text leaves out one prompt and not the next like it', () => {
  const twice = [{ id: 'm1', text: 'go on' }, { id: 'm2', text: 'go on' }];
  assert.deepEqual(posts({ asked: twice, declared: declared('go on') }), ['m2 in m2 default', 'r1 in m2 to m2 default']);
  assert.deepEqual(posts({ asked: twice, declared: declared('go on', 'go on') }), ['r1 in r1 aside']);
  assert.deepEqual(posts({ asked: twice, declared: declared('go') }).length, 3);
});

test('A40: a turn whose only prompt was declared has no message of the owner’s, so its silent reply is an aside', () => {
  assert.deepEqual(posts({ asked: typed('m1'), declared: declared('text of m1') }), ['r1 in r1 aside']);
});

test('A40: an aside carries the references of the declarations its turn spent, and no others', () => {
  const mail = (id) => ({ source: 'mail', id });
  const given = turn({ asked: typed('m1', 'm2'), declared: [{ text: 'text of m1', ref: mail('7') }, { text: 'text of m2' }, { text: 'unused', ref: mail('9') }] });
  assert.deepEqual(filing(given).posts, [{ id: 'r1', from: 'agent', thread: 'r1', text: 'done', filedBy: 'aside', fields: { typed: [mail('7')] } }]);
  assert.deepEqual(filing(turn({ othersHandedOver: true })).posts[0].fields, undefined);
});

test('A40: a turn with a declared text and a prompt of the owner’s files his prompt and the reply as usual, with no reference', () => {
  const given = turn({ asked: typed('m1', 'm2'), declared: [{ text: 'text of m1', ref: { source: 'mail', id: '7' } }] });
  assert.deepEqual(filing(given).posts, [
    { id: 'm2', from: 'owner', thread: 'm2', text: 'text of m2', filedBy: 'default' },
    { id: 'r1', from: 'agent', thread: 'm2', replyTo: 'm2', text: 'done', filedBy: 'default' },
  ]);
});

test('an aside names the latest MAX_FIELDS references of the declarations its turn spent, as many as a post holds', () => {
  const ids = Array.from({ length: MAX_FIELDS + 2 }, (_, index) => `m${index}`);
  const given = turn({ asked: typed(...ids), declared: ids.map((id) => ({ text: `text of ${id}`, ref: { source: 'mail', id } })) });
  assert.deepEqual(filing(given).posts[0].fields.typed.map(({ id }) => id), ids.slice(2));
});

test('filing gives back the declarations no prompt spent, for a later turn', () => {
  assert.deepEqual(filing(turn({ asked: [{ id: 'm1', text: 'go on' }], declared: declared('next', 'go on\n', 'go on') })).declared, declared('next', 'go on'));
});

test('a declared text matches its prompt whatever white space the terminal left around it or at its line ends', () => {
  assert.deepEqual(posts({ asked: [{ id: 'm1', text: 'one\ntwo' }], declared: declared('one\r\ntwo\n') }), ['r1 in r1 aside']);
});

test('an ask named by a prompt a program typed is a new one, since no post will head it', () => {
  const prompts = [{ id: 'm1', text: 'brief' }, { id: 'm2', text: 'his' }];
  assert.deepEqual(posts({ asked: prompts, declared: declared('brief'), said: { reply: ['m1'] } }), ['m2 in m2 agent', 'r1 in m2 to m2 agent']);
  assert.deepEqual(posts({ asked: prompts, declared: declared('brief'), said: { messages: { m2: 'm1' } } }), ['m2 in m2 agent', 'r1 in m2 to m2 default']);
});

test('filing a turn leaves the turn it was given as it was', () => {
  const given = turn({ asked: [handed('h1', 'A'), ...typed('m1', 'm2')], said: { messages: { m2: 'new' } }, declared: declared('text of m1') });
  const before = structuredClone(given);
  filing(given);
  assert.deepEqual(given, before);
});

test('a turn given fewer reply ids than it has asks to answer is refused rather than posted under none', () => {
  assert.throws(() => filing(turn({ asked: [handed('h1', 'A'), handed('h2', 'B')], reply: { text: 'done', ids: ['r1'] } })), RangeError);
});

import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { filing } from '../src/filing.mjs';

/** A turn with nothing in it, in a session the owner has written to, and what a case sets over it. */
const turn = (given) => ({ prompts: [], declared: [], handed: [], said: {}, latest: {}, reply: { text: 'done', ids: ['r1', 'r2', 'r3', 'r4'] }, startedBy: 'owner', ownerKnown: true, ...given });
const typed = (...ids) => ids.map((id) => ({ id, text: `text of ${id}` }));
const handed = (id, thread, answered = false) => ({ id, thread, answered });

/** What a turn posts, each as `<id> in <thread> [to <replied>] <mark>`. */
const posts = (given) => filing(turn(given)).map(({ id, thread, replyTo, filedBy }) => `${id} in ${thread}${replyTo === undefined ? '' : ` to ${replyTo}`} ${filedBy}`);

test('A40: one prompt and its reply are a thread the prompt heads', () => {
  assert.deepEqual(filing(turn({ prompts: typed('m1') })), [
    { id: 'm1', from: 'owner', thread: 'm1', text: 'text of m1', filedBy: 'default' },
    { id: 'r1', from: 'agent', thread: 'm1', replyTo: 'm1', text: 'done', filedBy: 'default' },
  ]);
});

const cases = {
  'A40: three prompts in one turn are one ask, answered at its latest': [
    { prompts: typed('m1', 'm2', 'm3') },
    ['m1 in m1 default', 'm2 in m1 default', 'm3 in m1 default', 'r1 in m1 to m3 default']],
  'A40: a prompt in a turn whose reply the agent says answers an earlier ask joins that ask': [
    { prompts: typed('m3'), said: { reply: ['A'] }, latest: { A: 'm2' } },
    ['m3 in A agent', 'r1 in A to m3 agent']],
  'A40: a message the agent gives an ask of its own heads it, and the reply goes to each ask the agent names': [
    { prompts: typed('m1', 'm2'), said: { messages: { m2: 'new' }, reply: ['m1', 'm2'] } },
    ['m1 in m1 agent', 'm2 in m2 agent', 'r1 in m1 to m1 agent', 'r2 in m2 to m2 agent']],
  'A40: a message the agent gives an ask of its own, with nothing said of the reply, leaves the others one ask and answers both': [
    { prompts: typed('m1', 'm2', 'm3'), said: { messages: { m2: 'new' } } },
    ['m1 in m1 default', 'm2 in m2 agent', 'm3 in m1 default', 'r1 in m1 to m3 default', 'r2 in m2 to m2 default']],
  'a message the agent files into an earlier ask goes there, and the rest are a new one': [
    { prompts: typed('m1', 'm2'), said: { messages: { m1: 'A' } } },
    ['m2 in m2 default', 'm1 in A agent', 'r1 in A to m1 default', 'r2 in m2 to m2 default']],
  'an ask named twice gets the reply once': [
    { prompts: typed('m1'), said: { reply: ['A', 'A'] } },
    ['m1 in A agent', 'r1 in A to m1 agent']],
  'a reply the agent says starts a new ask joins the prompts it has not filed elsewhere': [
    { prompts: typed('m1', 'm2'), said: { reply: ['new'] } },
    ['m1 in m1 agent', 'm2 in m1 agent', 'r1 in m1 to m2 agent']],
  'a reply the agent says starts a new ask, in a turn with no prompt, heads it': [
    { startedBy: 'background', said: { reply: ['new'] } },
    ['r1 in r1 agent']],
  'an ask named by a later prompt of the turn is headed by that prompt, posted before the one that joins it': [
    { prompts: typed('m1', 'm2'), said: { reply: ['m2'] } },
    ['m2 in m2 agent', 'm1 in m2 agent', 'r1 in m2 to m2 agent']],
  'prompts the agent files into each other are one ask, headed by the first': [
    { prompts: typed('m1', 'm2'), said: { messages: { m1: 'm2', m2: 'm1' } } },
    ['m1 in m1 agent', 'm2 in m1 agent', 'r1 in m1 to m2 default']],
  'A40: a message from a reader stays in its thread, posts nothing again, and is answered there': [
    { startedBy: 'member', handed: [handed('h1', 'A')] },
    ['r1 in A to h1 default']],
  'a message from a reader stays in its thread when the agent files the prompts of the turn elsewhere': [
    { prompts: typed('m1'), handed: [handed('h1', 'A')], said: { reply: ['B'] }, latest: { B: 'b1' } },
    ['m1 in B agent', 'r1 in B to m1 agent']],
  'a prompt typed in a turn a reader’s message began is an ask of its own, and both are answered': [
    { prompts: typed('m1'), handed: [handed('h1', 'A')] },
    ['m1 in m1 default', 'r1 in A to h1 default', 'r2 in m1 to m1 default']],
  'A40: messages from a reader on two threads are answered each in its own, at its latest': [
    { startedBy: 'member', handed: [handed('h1', 'A'), handed('h2', 'B'), handed('h3', 'A')] },
    ['r1 in A to h3 default', 'r2 in B to h2 default']],
  'A40: asks the agent answered itself get no copy of the reply': [
    { startedBy: 'member', handed: [handed('h1', 'A', true), handed('h2', 'B', true)] },
    []],
  'A40: a turn filed again once its first reply is posted, and so answers, gives the next ask the reply under the same id as before': [
    { startedBy: 'member', handed: [handed('h1', 'A', true), handed('h2', 'B')] },
    ['r2 in B to h2 default']],
  'an ask is answered where its latest message is, and not where only an earlier one is': [
    { startedBy: 'member', handed: [handed('h1', 'A'), handed('h2', 'A', true), handed('h3', 'B', true), handed('h4', 'B')] },
    ['r2 in B to h4 default']],
  'an ask the agent answered itself gets the reply when the agent names it': [
    { startedBy: 'member', handed: [handed('h1', 'A', true)], said: { reply: ['A'] } },
    ['r1 in A to h1 agent']],
  'A40: the reply of a turn background work began, with nothing said, heads an unfiled thread': [
    { startedBy: 'background' },
    ['r1 in r1 unfiled']],
  'the reply of a turn background work began goes to the ask the agent names, at its latest message': [
    { startedBy: 'background', said: { reply: ['B'] }, latest: { B: 'm2' } },
    ['r1 in B to m2 agent']],
  'a session the owner has never written to posts nothing': [
    { startedBy: 'background', ownerKnown: false },
    []],
  'A40: a turn another member’s message began, with nothing said, posts nothing': [
    { startedBy: 'member' },
    []],
  'A40: an interrupted turn posts its prompts, filed as they would have been, and no reply': [
    { prompts: typed('m1', 'm2'), said: { messages: { m2: 'A' } }, reply: undefined },
    ['m1 in m1 default', 'm2 in A agent']],
  'a reply with nothing in it is not posted': [
    { prompts: typed('m1'), reply: { text: ' \n', ids: ['r1'] } },
    ['m1 in m1 default']],
};

for (const [title, [given, expected]] of Object.entries(cases)) {
  test(title, () => {
    assert.deepEqual(posts(given), expected);
  });
}

test('a declared text leaves out one prompt and not the next like it', () => {
  const twice = [{ id: 'm1', text: 'go on' }, { id: 'm2', text: 'go on' }];
  assert.deepEqual(posts({ prompts: twice, declared: ['go on'] }), ['m2 in m2 default', 'r1 in m2 to m2 default']);
  assert.deepEqual(posts({ prompts: twice, declared: ['go on', 'go on'], startedBy: 'background' }), ['r1 in r1 unfiled']);
  assert.deepEqual(posts({ prompts: twice, declared: ['go'] }).length, 3);
});

test('a declared text matches its prompt whatever white space the terminal left around it or at its line ends', () => {
  assert.deepEqual(posts({ prompts: [{ id: 'm1', text: 'one\ntwo' }], declared: ['one\r\ntwo\n'], startedBy: 'member' }), []);
});

test('an ask named by a prompt a program typed is a new one, since no post will head it', () => {
  const prompts = [{ id: 'm1', text: 'brief' }, { id: 'm2', text: 'his' }];
  assert.deepEqual(posts({ prompts, declared: ['brief'], said: { reply: ['m1'] } }), ['m2 in m2 agent', 'r1 in m2 to m2 agent']);
  assert.deepEqual(posts({ prompts, declared: ['brief'], said: { messages: { m2: 'm1' } } }), ['m2 in m2 agent', 'r1 in m2 to m2 default']);
});

test('filing a turn leaves the turn it was given as it was', () => {
  const given = turn({ prompts: typed('m1', 'm2'), handed: [handed('h1', 'A')], said: { messages: { m2: 'new' } }, declared: ['text of m1'] });
  const before = structuredClone(given);
  filing(given);
  assert.deepEqual(given, before);
});

test('a turn given fewer reply ids than it has asks to answer is refused rather than posted under none', () => {
  assert.throws(() => filing(turn({ handed: [handed('h1', 'A'), handed('h2', 'B')], reply: { text: 'done', ids: ['r1'] } })), RangeError);
});

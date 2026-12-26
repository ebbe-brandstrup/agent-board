import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { MAX_PATH_LENGTH } from '../src/absolute-path.mjs';
import { attachmentPlan, attachmentsTaken, MAX_ATTACHMENTS } from '../src/attachments.mjs';
import { decideRequest } from '../src/forwarder/decisions.mjs';
import { parseRequest, postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { grantsFrom } from '../src/grants.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { handedMessage } from '../src/records.mjs';
import { BoardRefusal } from '../src/refusal.mjs';
import { recordOf } from './support/values/record-lookup.mjs';

const refusedAs = (code) => (error) => error instanceof BoardRefusal && error.code === code;
const [builder, critic] = ['run/builder', 'run/critic'].map((id) => MemberId.parse(id));
const POST = BoardId.parse('01JDQ0000000000000000000P1');
const FILES = Object.freeze({ at: '/shared/critic', seen: '/inbox' });
const planned = (paths, files = FILES) => attachmentPlan({ post: POST, files, paths });
const namesOf = (plan) => plan.map(({ seen }) => seen.slice(`/inbox/${POST}/`.length));

test("A47: each file is copied under the post's id in the member's folder as its sender reaches it, and named as the member sees it", () => {
  assert.deepEqual(planned(['/work/plan.md', '/work/out/chart.png']), [
    { copy: { from: '/work/plan.md', to: `/shared/critic/${POST}/plan.md` }, seen: `/inbox/${POST}/plan.md` },
    { copy: { from: '/work/out/chart.png', to: `/shared/critic/${POST}/chart.png` }, seen: `/inbox/${POST}/chart.png` },
  ]);
  assert.deepEqual(planned(['/work/plan.md'], { at: '/shared/', seen: '/' })[0], { copy: { from: '/work/plan.md', to: `/shared/${POST}/plan.md` }, seen: `/${POST}/plan.md` });
});

test('A47: files for a member whose entry names no folder are refused no-attachments', () => {
  assert.throws(() => attachmentPlan({ post: POST, files: undefined, paths: ['/work/plan.md'] }), refusedAs('no-attachments'));
});

test('two files of one name get two names, one that another file has already never given, and letter case tells none apart', () => {
  assert.deepEqual(namesOf(planned(['/a/plan.md', '/b/plan.md', '/c/plan-2.md', '/d/PLAN.md'])), ['plan.md', 'plan-2.md', 'plan-2-2.md', 'PLAN-3.md']);
  assert.deepEqual(namesOf(planned(['/a/.env', '/b/.env', '/a/Makefile', '/b/Makefile'])), ['.env', '.env-2', 'Makefile', 'Makefile-2']);
});

test("a file name cannot leave the member's folder: a path that ends in no plain name is refused as a bad invocation", () => {
  for (const path of ['/', '/work/..', '/work/.', '/work/', '/work/a\nb', `/work/${'x'.repeat(MAX_PATH_LENGTH)}`]) assert.throws(() => planned([path]), refusedAs('bad-invocation'), JSON.stringify(path));
});

test('a post carries at most as many files as the board takes', () => {
  const paths = Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, index) => `/work/${index}`);
  assert.equal(planned(paths.slice(1)).length, MAX_ATTACHMENTS);
  assert.throws(() => planned(paths), refusedAs('bad-invocation'));
});

/** What the builder sending `plan.md` to the critic under `POST` comes to, given the critic's list entry and what looking `POST` up gave: the folder copied into, or the refusal's code. */
const sentTo = (critics, lookUp) => {
  try {
    return attachmentsTaken({ from: builder, to: critic, post: POST, listed: critics === undefined ? [] : [{ id: critic, files: FILES, ...critics }], lookUp, paths: ['/work/plan.md'] }).folder;
  } catch (error) {
    return error.code;
  }
};
const shown = (post) => ({ status: 'fulfilled', value: { from: builder, to: critic, ...post } });
const refusedLookUp = (code) => ({ status: 'rejected', reason: new BoardRefusal(code, 'why') });
const lead = MemberId.parse('run/lead');

test("A51 files under an id the board holds as the sender's own post to the recipient are judged alike, the recipient retired since or not", () => {
  for (const retiredTo of [undefined, lead]) {
    assert.deepEqual([sentTo({ retiredTo }, shown()), sentTo({ retiredTo, files: undefined }, shown())], [FILES.at, 'no-attachments'], `retired to ${retiredTo}`);
  }
});

test('A51 files for a retired member are refused retired under no id, an id the board does not hold, and the id of a post of another sender or to another member', () => {
  const notHeld = [undefined, refusedLookUp('unknown-message'), shown({ from: lead }), shown({ to: lead })];
  assert.deepEqual(notHeld.map((lookUp) => sentTo({ retiredTo: lead }, lookUp)), ['retired', 'retired', 'retired', 'retired']);
  assert.deepEqual(notHeld.map((lookUp) => sentTo({}, lookUp)), [FILES.at, FILES.at, FILES.at, FILES.at]);
});

test('files under an id whose look-up fails are refused with the reason it failed for, and a sender that may not address the recipient is told that alone', () => {
  assert.deepEqual([sentTo({ retiredTo: lead }, refusedLookUp('bad-record')), sentTo({}, refusedLookUp('no-board'))], ['bad-record', 'no-board']);
  assert.equal(sentTo(undefined, refusedLookUp('bad-record')), 'not-granted');
});

const grants = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': { files: FILES } } });
const attached = [`/inbox/${POST}/plan.md`];
const decide = (attachments, { records = [], by = grants } = {}) => decideRequest({
  record: recordOf(records), grants: by, now: '2026-12-20T10:00:00.000Z', origin: { verifiedBy: 'credential' },
  entry: { owner: builder, name: requestFileName({ message: POST }), text: serialiseRequest(postRequest({ to: critic, text: 'see the plan', attachments })) },
});
const answer = ({ outcome, refusal }) => (outcome === 'refused' ? refusal.code : outcome);

test("a post carries its attachments to its recipient, and one without them says nothing of them", () => {
  const [post] = decide(attached).records;
  assert.deepEqual(post.attachments, attached);
  assert.deepEqual(handedMessage(post).attachments, attached);
  assert.equal('attachments' in handedMessage(decide(undefined).records[0]), false);
});

test("A47: a post naming a path outside its own folder among its recipient's files is refused no-attachments, as is any for a member with no folder", () => {
  for (const path of ['/etc/passwd', '/inbox/plan.md', `/inbox/${POST}/../plan.md`, `/inbox/${POST}/..`, `/inbox/${POST}/a/plan.md`, `/shared/critic/${POST}/plan.md`]) {
    assert.equal(answer(decide([...attached, path])), 'no-attachments', path);
  }
  const noFolder = grantsFrom({ members: { 'run/builder': { address: ['run/critic'] }, 'run/critic': {} } });
  assert.equal(answer(decide(attached, { by: noFolder })), 'no-attachments');
});

test('a post again under its id is the same post only with the same attachments', () => {
  const { records } = decide(attached);
  assert.equal(answer(decide(attached, { records })), 'settled');
  assert.deepEqual([undefined, [`/inbox/${POST}/other.md`]].map((again) => answer(decide(again, { records }))), ['id-reused', 'id-reused']);
});

test('a post request reads back with its attachments, and one of none, of too many, or of a path that is not absolute is refused as bad-record', () => {
  assert.deepEqual(parseRequest(serialiseRequest(postRequest({ to: critic, text: 'x', attachments: attached }))).attachments, attached);
  for (const attachments of [[], ['plan.md'], [7], Array.from({ length: MAX_ATTACHMENTS + 1 }, (_, index) => `/${index}`)]) {
    assert.throws(() => postRequest({ to: critic, text: 'x', attachments }), refusedAs('bad-record'), JSON.stringify(attachments));
  }
});

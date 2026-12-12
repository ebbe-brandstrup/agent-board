import { describe, test, beforeEach, afterEach } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { link, mkdir, stat, symlink, writeFile } from 'node:fs/promises';

import path from 'node:path';
import { GRANTS, MEMBERS } from './support/values/members.mjs';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { boardFiles } from './support/places/local/board-files.mjs';
import { postRequest, requestFileName, serialiseRequest } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { MemberId } from '../src/member-id.mjs';
import { systemClock } from '../src/system-clock.mjs';

const [builder, critic] = [MEMBERS.builder, MEMBERS.critic].map((id) => MemberId.parse(id));
const stranger = MemberId.parse('run/stranger');
/** A file another operating-system user owns, which this user may read. */
const OTHERS_FILE = '/private/etc/shells';

describe('what one member writes costs the others nothing', () => {
  let board;
  let files;
  let signal;
  beforeEach(async (t) => {
    signal = t.signal;
    board = await newLocalBoard();
    files = boardFiles(board.folder, signal);
    await board.grant(GRANTS);
  });
  afterEach(() => board.close());

  const delivered = async (from, to, text) => {
    const { value } = await board.run(['post', '--from', from, '--to', to, text]);
    return typeof (await board.run(['facts', value.id, '--as', to])).value.delivered === 'string';
  };
  const postText = (text) => serialiseRequest(postRequest({ to: critic, text }));
  const outboxFile = (member, asked) => path.join(files.folder.outbox(member), requestFileName(asked));

  test('the forwarder looks only in the folders of members the grants define', async () => {
    const asked = { message: BoardId.fresh(systemClock) };
    await files.writeToOutbox(stranger, asked, postText('from nobody granted'));
    await board.start();
    assert.ok(await delivered(MEMBERS.builder, MEMBERS.critic, 'after the pass'));
    assert.equal(await files.refusalNow(stranger, asked), undefined);
    assert.deepEqual((await files.recordedPosts()).map(({ text }) => text), ['after the pass']);
  });

  test('a request in a symbolic link is passed over and its target is not read', async () => {
    const elsewhere = path.join(path.dirname(board.folder), 'elsewhere.json');
    await writeFile(elsewhere, postText('through a link'));
    const asked = { message: BoardId.fresh(systemClock) };
    await mkdir(files.folder.outbox(builder), { recursive: true });
    await symlink(elsewhere, outboxFile(builder, asked));
    await board.start();
    assert.ok(await delivered(MEMBERS.critic, MEMBERS.builder, 'past the link'));
    assert.deepEqual((await files.recordedPosts()).map(({ text }) => text), ['past the link']);
  });

  test('a request hard-linked to a file another user owns is refused as bad-record, without quoting it', async (context) => {
    const asked = { message: BoardId.fresh(systemClock) };
    await mkdir(files.folder.outbox(builder), { recursive: true });
    const linked = await link(OTHERS_FILE, outboxFile(builder, asked)).then(() => true, () => false);
    if (!linked || (await stat(OTHERS_FILE)).uid === process.getuid()) return context.skip(`${OTHERS_FILE} cannot be hard-linked here, or this user owns it`);
    await board.start();
    const refusal = await files.refusalOf(builder, asked);
    assert.equal(refusal.code, 'bad-record');
    assert.match(refusal.message, /owned by another user/);
    assert.doesNotMatch(refusal.message, /shells|List/);
  });

  test('a refusal names what was wrong with a request and never what its file held', async () => {
    const asked = { message: BoardId.fresh(systemClock) };
    await files.writeToOutbox(builder, asked, 'sk-live-0123456789 a secret the member pasted');
    await board.start();
    const refusal = await files.refusalOf(builder, asked);
    assert.equal(refusal.code, 'bad-record');
    assert.doesNotMatch(refusal.message, /sk-live|secret/);
  });
});


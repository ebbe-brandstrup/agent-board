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
/**
 * A file another operating-system user owns, which this user may read. Linux refuses this user a
 * hard link to it, where `fs.protected_hardlinks` is set, as it is by default.
 */
const OTHERS_FILE = '/etc/shells';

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
  /** What the member is told when it posts again under the id of the request it placed, once a forwarder pass has looked at that request. */
  const toldWhenAskedAgain = async (asked) => {
    await board.afterAPass({ from: MEMBERS.critic, to: MEMBERS.orchestrator });
    return (await board.run(['post', '--from', MEMBERS.builder, '--to', MEMBERS.critic, '--id', asked.message.toString(), 'asked again'])).value;
  };
  const postText = (text) => serialiseRequest(postRequest({ to: critic, text }));
  const outboxFile = (member, asked) => path.join(files.folder.outbox(member), requestFileName(asked));

  test('a request in a symbolic link is passed over and its target is not read', async () => {
    const elsewhere = path.join(path.dirname(board.folder), 'elsewhere.json');
    await writeFile(elsewhere, postText('through a link'));
    const asked = { message: BoardId.fresh(systemClock) };
    await mkdir(files.folder.outbox(builder), { recursive: true });
    await symlink(elsewhere, outboxFile(builder, asked));
    await board.start();
    assert.ok(await delivered(MEMBERS.critic, MEMBERS.builder, 'past the link'));
    assert.deepEqual((await board.run(['posts', '--from', MEMBERS.builder, '--as', MEMBERS.orchestrator])).value.posts, []);
  });

  test('a request hard-linked to a file another user owns is refused as bad-record, without quoting it', async (context) => {
    const asked = { message: BoardId.fresh(systemClock) };
    await mkdir(files.folder.outbox(builder), { recursive: true });
    const linked = await link(OTHERS_FILE, outboxFile(builder, asked)).then(() => true, () => false);
    if (!linked || (await stat(OTHERS_FILE)).uid === process.getuid()) return context.skip(`this system refuses this user a hard link to ${OTHERS_FILE}, as Linux does where fs.protected_hardlinks is set, or this user owns it`);
    await board.start();
    const told = await toldWhenAskedAgain(asked);
    assert.equal(told.refused, 'bad-record');
    assert.match(told.why, /owned by another user/);
    assert.doesNotMatch(told.why, /shells|List/);
  });
});


import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { boardFolder, modeOf } from '../src/local/board-folder.mjs';
import { temporaryNameFor } from '../src/local/files.mjs';
import { ASKS, requestFileName } from '../src/forwarder/requests.mjs';
import { BoardId } from '../src/ids.mjs';
import { longestMemberId, MemberId } from '../src/member-id.mjs';
import { virtualClock } from './support/values/clock.mjs';
import { systemClock } from '../src/system-clock.mjs';

test('the folder holding members, and each member id segment in it, is shared and sticky', () => {
  assert.equal(modeOf(['members']), 0o1777);
  assert.equal(modeOf(['members', 'run']), 0o1777);
  assert.equal(modeOf(['members', 'run', 'critic']), 0o1777);
});

test("a member's outbox and state are writable by their owner alone", () => {
  assert.equal(modeOf(['members', 'run', 'critic', '.outbox']), 0o755);
  assert.equal(modeOf(['members', 'run', 'critic', '.state']), 0o755);
});

test("the board folder and the forwarder's folders are writable by their owner alone", () => {
  for (const parts of [[], ['forwarders'], ['grants']]) {
    assert.equal(modeOf(parts), 0o755, parts.join('/'));
  }
});

test('the record, the grants and the forwarders lie at the top of the board folder, beside the members folder', () => {
  const folder = boardFolder('/boards/one');
  assert.deepEqual(
    [folder.root, folder.record, folder.grants, folder.forwarders, folder.members],
    ['/boards/one', '/boards/one/record.sqlite', '/boards/one/grants', '/boards/one/forwarders', '/boards/one/members'],
  );
});

test("a member's outbox and state lie in a folder of its own under the members folder, one nested folder per segment of its id, and its heartbeat, armed receiver and wake record in its state", () => {
  const folder = boardFolder('/boards/one');
  const member = MemberId.parse('studio/agent-board/critic');
  assert.deepEqual(
    [folder.outbox(member), folder.state(member), folder.heartbeat(member), folder.receiver(member), folder.wakes(member)],
    [
      '/boards/one/members/studio/agent-board/critic/.outbox',
      '/boards/one/members/studio/agent-board/critic/.state',
      '/boards/one/members/studio/agent-board/critic/.state/heartbeat.json',
      '/boards/one/members/studio/agent-board/critic/.state/receiver.json',
      '/boards/one/members/studio/agent-board/critic/.state/wakes.sqlite',
    ],
  );
});

/** The most bytes in a path macOS takes, its terminating zero included. */
const PATH_MAX = 1024;

test("the longest member id's deepest file, a request's temporary file, leaves more than half of a path for the board folder", () => {
  const root = '/board';
  const request = requestFileName({ message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) });
  const deepest = path.join(boardFolder(root).outbox(longestMemberId()), temporaryNameFor(request, virtualClock().now()));
  const underBoard = path.relative(root, deepest);
  const boardLength = PATH_MAX - 1 - underBoard.length - 1;
  assert.ok(boardLength > PATH_MAX / 2, `${boardLength} bytes are left for the board folder`);
});

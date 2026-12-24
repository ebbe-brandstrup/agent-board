import { describe, test, eventually } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { newLocalBoard } from './support/places/local/board-factory.mjs';
import { slowBoardAtShutdown } from './support/places/pi/slow-board.mjs';
import { installedHarness, startRealHarness } from './support/places/real-harness/real-harness.mjs';
import { allInTurn } from './support/places/run-board.mjs';
import { scratchFolders } from './support/places/scratch.mjs';
import { GRANTS, MEMBERS } from './support/values/members.mjs';

/*
 * The case pi's flow cannot arrange: a board slow to record a session's end, with a receiver that
 * does not stop when asked. A probe loaded into the board's own commands holds them so
 * (`slowBoardAtShutdown`); pi itself runs as the flow runs it, against the scripted model. pi in
 * print mode exits only once nothing of its extension's holds its process, where `/quit`, Ctrl+D and
 * a closed window end it whatever the extension holds, so print mode is the end that shows the
 * extension lets go of a receiver it asked to stop.
 */

const { critic } = MEMBERS;
const scratch = scratchFolders('board-pi-');

describe('the pi extension in real pi against the scripted model, with the board slow to record its session\'s end', { skip: installedHarness('pi').leftOut }, () => {
  test("pi in print mode asks its session's receivers to stop before the end is recorded, and exits once the end is recorded though a receiver does not stop", async (t) => {
    const root = await scratch();
    const slow = await slowBoardAtShutdown(root);
    const board = await newLocalBoard();
    let harness;
    t.after(() => allInTurn([slow.close, () => harness?.close(), () => board.close(), () => harness?.nothingLeftRunning()]));
    await board.grant(GRANTS);
    await board.start();
    harness = await startRealHarness('pi', { program: installedHarness('pi').program, root, member: critic, boardEnvironment: { ...board.envOf(), ...slow.env }, boardFolder: board.folder });
    const stateNow = async () => (await board.run(['state', critic])).value.state;
    const printed = harness.print('hello');
    await eventually(t.signal, slow.stopped, (stopped) => stopped.length > 0, 'a receiver is asked to stop while the end waits on the board');
    const [running, stopped] = [await harness.receivers(), await slow.stopped()];
    assert.ok(running.length > 0 && running.every((receiver) => stopped.includes(receiver)), `every receiver still running, ${running}, was asked to stop: ${stopped}`);
    assert.equal(await stateNow(), 'listening', 'the end is not recorded before the receivers are asked to stop');
    await slow.letGo(t.signal);
    await printed;
    assert.equal(await stateNow(), 'offline');
  });
});

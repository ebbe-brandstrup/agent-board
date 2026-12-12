import { boardFolder } from '../../src/local/board-folder.mjs';
import { ownFoldersOf } from '../../src/local/board-folders.mjs';
import { whileWriterLockHeld } from '../../src/local/writer-lock.mjs';
import { MemberId } from '../../src/member-id.mjs';
import { systemClock } from '../../src/system-clock.mjs';

/**
 * Holds a member's writer lock until it is killed: `node writer-lock-holder.mjs <board folder> <member>`
 * prints `held` once it holds the lock, and holds it while its standard input stays open.
 */
const [folder, member] = process.argv.slice(2);
const own = await ownFoldersOf(boardFolder(folder), MemberId.parse(member));
await whileWriterLockHeld(own, { clock: systemClock }, async () => {
  process.stdout.write('held\n');
  await new Promise((resolve) => process.stdin.on('end', resolve).resume());
});

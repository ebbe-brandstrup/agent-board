import { Answer } from '../command.mjs';
import { subcommand } from '../subcommands.mjs';
import { agyHook } from './hooks.mjs';

/**
 * `board-agy-hook`: the hook command of the agy plugin, which agy runs for each of the plugin's
 * events with the event on standard input. It prints the event's result shape alone, as agy reads
 * it, and reports a failure on standard error as `agyHook` says.
 */
export const AGY_HOOK = subcommand(
  '<name>',
  'Answers the agy plugin\'s hook <name>, `pre-invocation`, `post-invocation`, `stop` or `pre-tool-use`, for the event on standard input, as the member BOARD_MEMBER names. Each first records what its event means for the conversation\'s turn, where the agy row maps it: `pre-invocation` a turn started, `post-invocation` an event within the turn, `stop` the turn ended. Then `post-invocation` marks read each message framed in the steps the model call newly showed, `stop` sends the agent back to start a receiver where the member is not present and a receiver was armed or a prompt typed since it last did, and `pre-tool-use` allows the receiver command `stop` asks for. It prints only the event\'s result shape: `{}` where it has nothing to say, and for `pre-tool-use` nothing at all.',
  async ({ name }, io) => {
    const { stdout, stderr } = await agyHook(name, { env: io.env, input: await io.readStdin(), io: { board: io.board, port: io.port, readFile: io.readFile, writeFile: io.writeFile, harnessProcess: io.harnessProcess, eventTime: io.eventTime } });
    return new Answer({}, { stdout, ...(stderr === '' ? {} : { stderr }) });
  },
);

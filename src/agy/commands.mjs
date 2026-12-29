import { Answer } from '../command.mjs';
import { Command } from '../contract.mjs';
import { agyHook } from './hooks.mjs';

/**
 * `board-agy-hook`: the hook command of the agy plugin, which agy runs for each of the plugin's
 * events with the event on standard input. It prints the event's result shape alone, as agy reads
 * it, and reports a failure on standard error as `agyHook` says.
 */
export const AGY_HOOK = new Command({
  form: '<name>',
  does: "Answers one hook of the board's agy plugin: <name> is `session-start`, `pre-invocation`, `post-invocation` or `stop`, and agy gives its event on standard input. Each records what the event means for the turn of the member BOARD_MEMBER names. `session-start` and a turn's first `pre-invocation` record the conversation as the process's newest where a prompt began the turn; `session-start` and every `pre-invocation` tell the agent its member identity once per run, and ask it to start the board's receiver, and then go on with its work, where none is attached for the conversation; every `pre-invocation` tells the agent the message id of each prompt newly typed; `post-invocation` also marks read each message the model was newly shown; and `stop` has the turn posted once agy has ended it (`board-turn`), and sends the agent back to start the board's receiver where none is attached for the conversation and either agy has already told the agent that its last receiver ended or the agent started none in this agy process, and after a turn that failed also where that receiver has ended and agy has yet to tell the agent. None asks it while a receiver the agent started runs, about to attach or standing by for another conversation of the same process. A request is not repeated by `session-start` or `pre-invocation`; `stop` makes it once more where one they made was left undone, and once more after a turn that failed, as the model call that carried it may be the one that failed. Each asks anew once a receiver was attached for the conversation, a prompt typed, a message answered or agy started again.",
  prints: "What agy takes for that event and nothing else: { } where the hook has nothing to say, or where it failed, which it then reports on standard error, exit 0. A refusal is its reason on standard error, exit 1, with this contract after it for a bad invocation; --help goes there too.",
  refuses: { 'bad-invocation': 'no <name>, or one that is no hook of the plugin' },
  forHarness: true,
  run: async ({ name }, io) => {
    const { stdout, stderr, gaveUp } = await agyHook(name, { env: io.env, input: await io.readStdin(), io });
    return new Answer({}, { stdout, ...(stderr === '' ? {} : { stderr }), gaveUp });
  },
});

import { stepFaultComesTo } from '../forwarder/step-fault.mjs';
import { isOfTheBoard } from './failures.mjs';

/** The most asks of the server's a step of a pass has waiting side by side. */
export const SIDE_BY_SIDE = 50;

/**
 * Does `work` for each of `items`, `SIDE_BY_SIDE` of them at a time, and calls `progressed` after each such
 * group, so what waits on the server between two reports is one item's work, however many items there are.
 * Where the work of any fails, the rest of its group is let end first, so none goes on past this, and no
 * later group is begun.
 *
 * @template T, R
 * @param {T[]} items
 * @param {(item: T) => Promise<R>} work
 * @param {() => Promise<void>} progressed
 * @returns {Promise<R[]>} what each gave, in the order of `items`
 * @throws the first failure among a group's, and what `progressed` throws
 */
export async function sideBySide(items, work, progressed) {
  const given = [];
  for (let at = 0; at < items.length; at += SIDE_BY_SIDE) {
    const group = await Promise.allSettled(items.slice(at, at + SIDE_BY_SIDE).map(work));
    const failed = group.find(({ status }) => status === 'rejected');
    if (failed !== undefined) throw failed.reason;
    given.push(...group.map(({ value }) => value));
    await progressed();
  }
  return given;
}

/**
 * `progressed` as work that steps past its own faults reports it, and whether an error is one it threw: a
 * renewal that failed or the run's stop, which end the pass, as no fault stepped past does.
 *
 * @param {() => Promise<void>} progressed
 * @returns {{ progressed: () => Promise<void>, threw: (error: unknown) => boolean }}
 */
export function reportedSteps(progressed) {
  const thrown = new Set();
  return {
    progressed: async () => {
      try {
        await progressed();
      } catch (error) {
        thrown.add(error);
        throw error;
      }
    },
    threw: (error) => thrown.has(error),
  };
}

/**
 * One pass of the forwarder's, made a step at a time, with what its steps did counted. Once the run's stop has
 * ended one, those after it do nothing.
 *
 * @param {object} run
 * @param {import('../forwarder/faults-said.mjs').SayFault} run.sayFault
 * @param {() => Promise<void>} run.progressed
 * @param {(error: unknown) => boolean} run.stopped
 * @returns {{ step: (at: string, work: (progressed: () => Promise<void>) => Promise<number | void>) => Promise<void>,
 *   decided: (work: (progressed: () => Promise<void>) => Promise<{ pass: object, stopped?: true }>) => Promise<void>,
 *   done: () => { pass: { recorded: number, acknowledged: number, refused: number }, stopped?: true } }}
 *   - `step` makes one step, whose `work` gives how many facts it wrote, if any, and steps past a fault of the
 *     step's own work, said to be `at`, as `stepFaultComesTo` decides. It throws what ends the pass.
 *   - `decided` makes the step that decides requests, whose work steps past its own faults, counts what it
 *     did and tells of the run's stop itself, so whatever it throws is thrown.
 *   - `done` gives what the steps that ran to their end did, what one wrote before a fault or the run's stop
 *     ended it left out, and `stopped` where that stop ended one.
 */
export function passInSteps({ sayFault, progressed, stopped }) {
  const reported = reportedSteps(progressed);
  const pass = { recorded: 0, acknowledged: 0, refused: 0 };
  let isStopped = false;
  return {
    step: async (at, work) => {
      if (isStopped) return;
      try {
        pass.recorded += await work(reported.progressed) ?? 0;
      } catch (error) {
        const comesTo = stepFaultComesTo({ stop: stopped(error), fromReportingProgress: reported.threw(error), ofTheBoard: isOfTheBoard(error) });
        if (comesTo === 'ends-the-pass') throw error;
        if (comesTo === 'stopped') isStopped = true;
        else sayFault(at, error);
      }
    },
    decided: async (work) => {
      if (isStopped) return;
      const { pass: did, stopped: ended = false } = await work(reported.progressed);
      for (const [kind, count] of Object.entries(did)) pass[kind] += count;
      isStopped = ended;
    },
    done: () => (isStopped ? { pass, stopped: true } : { pass }),
  };
}

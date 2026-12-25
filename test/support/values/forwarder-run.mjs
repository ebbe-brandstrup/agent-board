import { BoardRefusal } from '../../../src/refusal.mjs';
import { RENEWALS_PER_LEASE } from '../../../src/forwarder/liveness.mjs';
import { timingOf } from '../../../src/timing.mjs';
import { virtualClock } from './clock.mjs';

export const LEASE_MS = 1000;
export const RENEWAL_MS = LEASE_MS / RENEWALS_PER_LEASE;
/** The clock and the forwarder lease a run is given. */
export const timingOn = (clock) => timingOf({ forwarder: LEASE_MS }, clock);
/** A run's options on a clock of its own, with `watch` of 20 ms unless given. */
export const optionsOf = ({ emit = () => {}, ...more } = {}) => ({ watch: 20, emit, timing: timingOn(virtualClock()), ...more });
export const outOfReach = (why) => new BoardRefusal('no-board', why);
export const isNoBoard = (error) => error instanceof BoardRefusal && error.code === 'no-board';
/** What a pass that did nothing answers; frozen, as every case shares it. */
export const idle = Object.freeze({ pass: Object.freeze({ recorded: 0, acknowledged: 0, refused: 0 }) });

/** A store that records what the run asks of it, its passes answered from `passes` in turn and then idle. */
export function doorOf({ passes = [], renew = async () => {}, outlives = () => false } = {}) {
  const asked = [];
  const releasedFailing = [];
  const door = {
    where: 'the-board',
    take: async () => asked.push('take'),
    open: async () => asked.push('open'),
    pass: async (progressed, stopped) => {
      const line = passes.shift() ?? idle;
      try {
        await progressed();
      } catch (error) {
        if (!stopped(error)) throw error;
        return { ...line, stopped: true };
      }
      return line;
    },
    renew: async () => {
      asked.push('renew');
      await renew();
    },
    outlives,
    release: async (failure) => {
      asked.push('release');
      releasedFailing.push(failure);
    },
    close: async () => asked.push('close'),
  };
  return { door, asked, releasedFailing };
}

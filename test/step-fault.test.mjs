import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { stepFaultComesTo } from '../src/forwarder/step-fault.mjs';

const fault = (known) => ({ stop: false, fromReportingProgress: false, ofTheBoard: false, ...known });

test("the run's stop met in a step stops the pass, whether the report of progress threw it or not", () => {
  assert.equal(stepFaultComesTo(fault({ stop: true, fromReportingProgress: true })), 'stopped');
  assert.equal(stepFaultComesTo(fault({ stop: true })), 'stopped');
});

test('a report of progress that failed, as a renewal of the forwarder lease does, ends the pass and is not stepped past', () => {
  assert.equal(stepFaultComesTo(fault({ fromReportingProgress: true })), 'ends-the-pass');
});

test("a fault of the board ends the pass, and any other fault of the step's own work is stepped past", () => {
  assert.equal(stepFaultComesTo(fault({ ofTheBoard: true })), 'ends-the-pass');
  assert.equal(stepFaultComesTo(fault()), 'stepped-past');
});

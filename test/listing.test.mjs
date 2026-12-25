import { test } from './support/values/watchdog.mjs';
import assert from 'node:assert/strict';
import { refuseUnlessMayListInbox, refuseUnlessMayListPosts, refuseRecordsToAPoster } from '../src/listing.mjs';
import { MemberId } from '../src/member-id.mjs';
import { BoardRefusal } from '../src/refusal.mjs';

const [critic, builder, orchestrator] = ['run/critic', 'run/builder', 'run/orchestrator'].map((id) => MemberId.parse(id));
const refusedWith = (code, why) => (error) => error instanceof BoardRefusal && error.code === code && error.message === why;

test("a reader the board lets read a member's traffic lists that member's posts", () => {
  assert.doesNotThrow(() => refuseUnlessMayListPosts(critic, builder, true));
});

test("a reader the board does not let read a member's traffic is refused not-granted, saying whose posts it may not read", () => {
  assert.throws(() => refuseUnlessMayListPosts(critic, orchestrator, false), refusedWith('not-granted', 'run/critic may not read the posts of run/orchestrator'));
});

test("a reader the board lets read a member's inbox lists it", () => {
  assert.doesNotThrow(() => refuseUnlessMayListInbox(orchestrator, builder, true));
});

test("a reader the board does not let read a member's inbox is refused not-granted, saying whose inbox it may not read, and what to do where the board gives that", () => {
  assert.throws(() => refuseUnlessMayListInbox(critic, builder, false), refusedWith('not-granted', 'run/critic may not read the inbox of run/builder'));
  assert.throws(() => refuseUnlessMayListInbox(critic, builder, false, 'issue it again'), refusedWith('not-granted', 'run/critic may not read the inbox of run/builder; issue it again'));
});

test("the board's records are given to a member that may post to no one", () => {
  assert.doesNotThrow(() => refuseRecordsToAPoster(critic, false));
});

test("a member that may post is refused the board's records as not-granted, saying the board gives them only to a member that posts nothing", () => {
  assert.throws(() => refuseRecordsToAPoster(builder, true), refusedWith('not-granted', 'run/builder may post, and the board gives its records only to a member that posts nothing'));
});

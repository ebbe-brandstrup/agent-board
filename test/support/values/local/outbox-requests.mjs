import { acknowledgeRequest, ASKS, postRequest, serialiseRequest } from '../../../../src/forwarder/requests.mjs';
import { BoardId } from '../../../../src/ids.mjs';
import { systemClock } from '../../../../src/system-clock.mjs';

/** Fresh message ids in the order their names sort, which is the order the board decides them in. */
export const idsInOrder = (count) => Array.from({ length: count }, () => BoardId.fresh(systemClock)).sort((a, b) => a.toString().localeCompare(b.toString()));

/** A post request to `to`, as a member's command writes it. */
export const postTo = (to, text, replyTo) => ({ asked: { message: BoardId.fresh(systemClock) }, text: serialiseRequest(postRequest({ to, text, replyTo })) });

/** An acknowledgement of a message the board does not hold, which only waits. */
export const waitingAcknowledgement = () => ({ asked: { message: BoardId.fresh(systemClock), fact: ASKS.acknowledge, attempt: BoardId.fresh(systemClock) }, text: serialiseRequest(acknowledgeRequest()) });

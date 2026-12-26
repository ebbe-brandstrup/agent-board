import { JetStreamApiError, jetstream } from '@nats-io/jetstream';
import { BoardRefusal } from '../refusal.mjs';
import { askedAgain } from './asking-again.mjs';
import { lastOn } from './stored-messages.mjs';
import { isWrongLastSequence } from './stream-writes.mjs';
import { BOARD_FORM } from '../board-form.mjs';
import { STREAM } from './layout.mjs';
import { SUBJECTS } from './subjects.mjs';

/** JetStream's error code for a stream that is not there. */
const STREAM_NOT_FOUND = 10059;

/**
 * The form a board names for itself (`BOARD_FORM`), which says two things at once: its records are
 * ones this build reads, and the board is whole. Provisioning writes it as its last step, so a board
 * whose provisioning was cut short, wherever the cut was, names none, and no forwarder serves it.
 */

/**
 * Writes the form of a new board as the first record of its stream, which every later one follows:
 * the server takes it only while the stream holds nothing, so a board another build made is never
 * named as in this build's form. A board that names its form already is left as it is.
 *
 * @param {object} nc a connection whose user may write the board's stream, on which everything else
 *   the board holds has been made
 */
export async function nameFormOfWholeBoard(nc) {
  try {
    await askedAgain(nc, () => jetstream(nc).publish(SUBJECTS.form, BOARD_FORM, { expect: { lastSequence: 0 } }));
  } catch (error) {
    if (!isWrongLastSequence(error)) throw error;
  }
}

/**
 * Refuses to serve a board that does not name this build's form. A forwarder cannot tell one whose
 * provisioning was cut short from one another build made, and provisioning can, so the refusal names
 * the one step that is right for both.
 *
 * @param {object} jsm a JetStream manager whose user may read the board's stream and ask about it
 * @param {string} server the board's server, as the refusal names it
 * @throws {BoardRefusal} `bad-record` for a board that names another form, or none, or that is not made
 */
export async function refuseToServeAnotherForm(jsm, server) {
  const held = await heldBy(jsm);
  if (held.form !== BOARD_FORM) throw anotherForm(server, held, 'run `board provision`, which finishes a board that holds nothing yet, and for one another build made says how to start a new board');
}

/**
 * Refuses to provision a board that holds records in another form than this build's. There is no
 * upgrade path, so it is refused whole, and changes nothing. One that holds no record is taken,
 * whatever else of it is made.
 *
 * @param {object} jsm a JetStream manager whose user may read the board's stream and ask about it
 * @param {string} server the board's server, as the refusal names it
 * @throws {BoardRefusal} `bad-record` for a board that holds records and names another form, or none
 */
export async function refuseToProvisionAnotherForm(jsm, server) {
  const held = await heldBy(jsm);
  if (held.records > 0 && held.form !== BOARD_FORM) throw anotherForm(server, held, 'another build made it and this build does not read it, so start a new board: make a new account, name it as `issuer` in the configuration of every member and of the installation, run `board provision` as a user of it, give the forwarder its signing key, and give each member a credential from `board issue` under it, held by a `board keep` started anew');
}

/**
 * How many records the board holds and the form it names. The count is read first: a form written
 * between the two reads, by a provisioning that runs at the same time, is then seen.
 *
 * @returns {Promise<{ records: number, form?: string }>} none of either where the board's stream is not made
 */
async function heldBy(jsm) {
  try {
    const { state } = await jsm.streams.info(STREAM);
    return { records: state.messages, form: (await lastOn(jsm, STREAM, SUBJECTS.form))?.string() };
  } catch (error) {
    if (error instanceof JetStreamApiError && error.code === STREAM_NOT_FOUND) return { records: 0 };
    throw error;
  }
}

/**
 * @param {object} client a client whose credential may get the board's first record (`permissionsFor`)
 * @returns {Promise<string | undefined>} what tells the board from every one made apart from it: when
 *   the server stored its first record, the form, which is written once and stays, and which an older copy of
 *   the stream put back shares; undefined for a board that names no form
 */
export async function boardNamed(client) {
  return (await client.get(STREAM, SUBJECTS.form))?.time?.toISOString();
}

function anotherForm(server, { form }, advice) {
  const says = form === undefined ? 'does not name the form of its records' : `names the form ${JSON.stringify(form)} for its records, not ${JSON.stringify(BOARD_FORM)}`;
  return new BoardRefusal('bad-record', `the board at ${server} ${says}: ${advice}`);
}

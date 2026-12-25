import { EMPTY_TURN_RECORD, parseTurnRecord, serialiseTurnRecord } from '../turn-record.mjs';
import { ownRecords } from './own-records.mjs';

/** Each member's turn record on the local board (`turn-record.mjs`), kept in its state folder as `own-records.mjs` says. */
export const TURN_RECORDS = ownRecords({ place: 'turn', what: 'turn record', empty: EMPTY_TURN_RECORD, parse: parseTurnRecord, serialise: serialiseTurnRecord });

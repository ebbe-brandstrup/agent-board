import { a4Read } from './contract/a4-read.mjs';
import { a5OneReceiver } from './contract/a5-one-receiver.mjs';
import { a6Rows } from './contract/a6-rows.mjs';
import { a17AgyStop } from './contract/a17-agy-stop.mjs';
import { a14Frame } from './contract/a14-frame.mjs';
import { a15Wakes } from './contract/a15-wakes.mjs';
import { newNatsBoard } from './nats/board-factory.mjs';

for (const contractCase of [a4Read, a5OneReceiver, a6Rows, a14Frame, a15Wakes, a17AgyStop]) contractCase(newNatsBoard);

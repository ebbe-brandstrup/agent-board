import { a4Read } from './contract/a4-read.mjs';
import { a5OneReceiver } from './contract/a5-one-receiver.mjs';
import { a6Rows } from './contract/a6-rows.mjs';
import { a14Frame } from './contract/a14-frame.mjs';
import { newNatsBoard } from './nats/board-factory.mjs';

for (const contractCase of [a4Read, a5OneReceiver, a6Rows, a14Frame]) contractCase(newNatsBoard);

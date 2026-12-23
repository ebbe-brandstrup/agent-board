/**
 * Loaded with `--import` into a receiver's process: once the process has handled its first SIGHUP,
 * it stops itself, so a case can send the next signal strictly after the receiver has handled the
 * first. It adds no handler of its own past that first signal, so how the process meets a later
 * one is the receiver's alone.
 */
process.prependOnceListener('SIGHUP', () => setImmediate(() => process.kill(process.pid, 'SIGSTOP')));

# The first release of agent-board: plan

**Goal:** release `v0.1.0` of the board: the `board` command, the local and NATS adapters, the receiver with its
harness rows, the recorder, one contract suite both adapters pass, and a one-file build other tools vendor.

**Design:** [`2026-11-26-165817-first-release-design.md`](2026-11-26-165817-first-release-design.md). Its section 3
holds the parts by id and section 4 the criteria; this plan restates neither. Each task names what it delivers.

**Journal:** [`.journals/2026-11-26-165817-first-release.md`](../../.journals/2026-11-26-165817-first-release.md).

## Implementation handoff

- **Journal:** `.journals/2026-11-26-165817-first-release.md`
- **Branch:** `implement/first-release`
- **Merges into:** `main`, left at `96c85255ed5afa7d35275da0e9c61b39c99551dd`.
- **Baseline:** `f229f2e`.
- **Batches:** B1 = T1–T3, B2 = T4, B3 = T5, B4 = the one-file build of the local board and the receiver (T7's
  build half, an untagged preview for the owner to try, with the documentation check below), B5 = T6, B6 = the rest of T7 and the tag, then T8 by the
  orchestrator.
- **Documentation check:** B4 adds an npm script `check:docs` running this package's own checks on its documents (what
  they are is decided in B4: they cover what a change to the documents alone can break), and a `TESTING.md` saying how
  the gates run and that a change touching only documents runs `check:docs` in place of the full gate.

**Stack:** Node 24 ESM with no build step for the source, `node --test`, `node:sqlite`, nats.js v3
(`@nats-io/transport-node`, `@nats-io/jetstream`, `@nats-io/kv`, `@nats-io/nkeys`, `@nats-io/jwt`), OTLP/HTTP JSON
sent with `fetch` for the recorder's spans, and esbuild for the one-file build.

## Constraints on every task

- Callers name no adapter: only the `board` command reads the configuration.
- Every subcommand prints one JSON value; exit 0 success, 1 a refusal, 2 a bad invocation.
- A credential reaches a member on standard input only.
- Nothing needs a network when no configuration exists.
- A source file is at most 400 lines.
- A test that needs a NATS server starts `nats-server` itself on an ephemeral port (`-p -1`) and stops it by its PID.
- Each part is a pure core with doors at its edge; each task is built test first, each case seen failing before its
  code.

## Tasks

| Done | Task | Delivers | Parts | Criteria |
| --- | --- | --- | --- | --- |
| [x] | T1 | The package's skeleton: `package.json` (`@ebbe-brandstrup/agent-board`, `bin: { board: bin/board.mjs }`, MIT, Node ≥ 24), `LICENSE`, `README.md`, a CI workflow running the quick gate, and `board --help` listing the six subcommands and `forward` in the forms the design fixes. | — | R1 |
| [x] | T2 | Member id and the board configuration. | P-ID, P-CFG | A9 |
| [x] | T3 | Records and grants, pure functions only. | P-REC, P-GR | A1 and A2 at the core |
| [x] | T4 | The local board, the `board` command and the contract suite, run on the local adapter. | P-PORT, P-LOCAL | A1, A2, A3, A7, A9, A13 |
| [x] | T5 | The receiver, its harness rows and read from the session's event. | P-RCV, P-ROWS | A4, A5, A6, A14 |
| [x] | T6 | The NATS adapter and the issuer; the contract suite on both adapters. | P-NATS, P-ISS | A1, A2, A3, A7, A13 on NATS |
| [x] | T7 | The recorder and the one-file build; tag `v0.1.0` on the commit holding `dist/`. | P-RECD, P-BUILD | A10, A11, R1 |
| [x] | T8 | The record: `EFFORTS.md`, `CHART.md`, `PROTOTYPING.md`, the journal's closing entry, the roadmap entry removed, this design and plan moved to `specs/done/`. | — | — |

Once T7's tag exists, the consumers that vendor the build are told its tag, its commit and where `dist/` is.

# Local M00 contract

The source-only npm workspace @warppact/contracts-v2 exports shared/v2/index.ts on Node 22.22.0. Use TypeScript 5.9.3 with NodeNext and noEmit for direct TS imports. The JSON codecs use explicit nulls and canonical UTF-8 strings. Asset names and address bytes use lower-case hex. Scope.network is the genesis digest, distinct from x402 network names. Wire checks do not replace ledger validation. W01 publishes ledger CBOR vectors for lead review in M03. The provisional ABI registry contains no usable deployment.

Run node tools/v2/check.mjs M00B from the root. With the pinned compiler installed use npm exec --offline -- tsc --noEmit --strict --target es2022 --module nodenext shared/v2/index.ts. Verify source hashes using shasum -a 256 -c spec/v2/MANIFEST.sha256 at the foundation commit.

For later tasks BASE must be the exact accepted predecessor merge. Supply checks/TASK.test.mjs under the first owned directory in planning/v2/foundation/ownership.json (skip individual .ak files). Use node:test with explicit passing assertions and invoke affected type checks or Aiken checks from that suite when required. The runner rejects empty work, foreign paths, missing suites, skipped and TODO cases. It does not run CI, submit transactions or certify chain evidence. Worker checks only after first-wave release.

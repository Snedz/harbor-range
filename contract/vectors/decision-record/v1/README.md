# Harbor decision-record v1 conformance

These vectors pin the canonical bytes emitted by independent implementations.
An emitter reads one JSON object per invocation from stdin and writes its
expected bytes to stdout, including the final newline.

- `emit/cases.json` lists emitter inputs and expected output files.
- `emit/*.out` contains exact stdout bytes.
- `verify/cases.json` lists verifier expectations.
- `verify/*.jsonl` contains the corresponding verification inputs.

Run the bundled JavaScript or Python reference emitter from the repository root:

```sh
harbor-range conformance --emitter "node contract/emit/conformance-emitter.js"
harbor-range conformance --emitter "python3 contract/emit/conformance_emitter.py"
```

The Python signed case requires the existing `cryptography` package.
The fixed Ed25519 key in this directory is the published RFC 8032 §7.1 TEST 1
key. It is public test material and must never be used for real records.

Regenerate expected outputs and verification fixtures with
`node scripts/gen_record_vectors.js`. The generator uses the JavaScript
reference emitter; review any resulting changes before committing them.

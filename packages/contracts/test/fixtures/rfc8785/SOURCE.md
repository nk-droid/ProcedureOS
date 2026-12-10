# RFC 8785 test vectors

`input/` and `output/` are copied byte for byte from
[cyberphone/json-canonicalization](https://github.com/cyberphone/json-canonicalization) `testdata/`
at commit `32a48195b9b20fe67b1795e39e4509f14d860b45`, the test data published by the RFC 8785
authors. Copyright 2018 Anders Rundgren, Apache License 2.0.

Each `output/<name>.json` is the exact canonical form of `input/<name>.json`, with no trailing
newline. Prettier ignores this directory so the bytes stay exact.

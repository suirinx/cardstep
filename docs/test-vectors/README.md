# CardStep v1 Cross-Platform Crypto Test Vectors

Deterministic vectors shared between Desktop (Node.js `node:crypto`) and Android (Kotlin/JVM) to verify 100% wire compatibility for `.csbackup` (`CSBACKUP`) and encrypted sync (`CSSYNC01`) envelopes (see [CARDSTEP_V1_CONTRACT.md](../CARDSTEP_V1_CONTRACT.md) §4–§5).

## Files

- `csbackup-v1.json`: `CSBACKUP` envelope (`HKDF info = "cardstep-v1-csbackup-file-key"`) wrapping short UTF-8 bytes.
- `cssync01-v1.json`: `CSSYNC01` envelope (`HKDF info = "cardstep-v1-sync-key"`) wrapping a canonical `CardStepSyncEnvelopeV1` JSON payload (1 card, 1 statement, 1 transaction, 1 installment, 1 dismissal).

## Binary Layout

```text
magic (8 ASCII bytes: "CSBACKUP" | "CSSYNC01")
|| uint32BE(headerBytes.length)
|| headerBytes (UTF-8 JSON)
|| AES-256-GCM ciphertext(gzip(plaintext))
|| GCM authTag (16 bytes)
```

- **KDF**: `masterKey = scrypt(UTF8(passphrase), salt, N=16384, r=8, p=1, dkLen=32)`
- **HKDF**: `key = HKDF-SHA256(ikm=masterKey, salt=salt, info=UTF8(hkdfInfo), length=32)`
- **AAD**: `magic || uint32BE(headerBytes.length) || headerBytes`

## How to Verify Across Platforms

1. Derive `masterKey` and `key` from `passphrase` and `saltHex` / `saltB64`, and assert exact hex equality against `derivedMasterKeyHex` and `derivedKeyHex`.
2. Verify `aadHex` matches the prefix bytes of `blobHex` / `blobB64`.
3. Decrypt and gunzip `blobHex` / `blobB64` with `passphrase`, and assert exact byte equality against `plaintextHex` / `plaintextB64` (and for `cssync01-v1.json`, validate the parsed JSON against `CardStepSyncEnvelopeV1`).
4. **Important on gzip determinism**: Gzip headers (OS byte, compression level flags) and deflate streams can differ across zlib / JVM implementations. Decoders **must** decrypt and gunzip the stored `blobHex` / `blobB64` and compare the recovered plaintext, rather than comparing freshly re-encrypted ciphertexts byte-for-byte.

# AuraCloud

AuraCloud is a private media backup application. The Node.js, Express, and TypeScript application owns vault unlocking, cryptography, file processing, REST APIs, SQLite metadata, the replication pool, anti-entropy, and dashboard delivery. The Go program in `sidecar/main.go` is limited to Tailscale `tsnet` identity/state, peer status, and encrypted mesh transport. The browser dashboard is `web/index.html`.

## Architecture

```text
src/server.ts            Express REST API, vault lifecycle, upload/download, sync scheduling
src/crypto.ts            Argon2id, 2 MiB chunk size, AES-256-GCM, SHA-256 content IDs
src/manifest.ts          SQLite manifest, chunk mappings, device and replication metadata
src/replication.ts       Shared three-worker pool and anti-entropy manifest reconciliation
src/benchmark.ts         Configurable local and optional live-peer benchmark
sidecar/main.go          tsnet node, localhost control API, mesh forwarding only
sidecar/go.mod           Isolated Tailscale sidecar module
web/index.html           Per-device dashboard, upload workflow, dark/light theme
.auracloud_data/         Runtime chunks, manifest.db, recovery salt, tsnet identity
```

Uploads are split into fixed 2 MiB chunks. AuraCloud derives a 32-byte vault key from the passphrase and 16-byte recovery salt with Argon2id (64 MiB memory, 3 iterations, 4 lanes). Each chunk is encrypted with AES-256-GCM using a fresh 12-byte nonce and file/index AAD. The SHA-256 CID is calculated over ciphertext; disk records contain `[nonce][ciphertext + 16-byte authentication tag]`. Decryption validates the tag and fails closed on a wrong key or tampering.

`manifest.db` uses SQLite WAL mode, foreign keys, and a five-second busy timeout. It tracks files, ordered chunk mappings, device metadata, and durable per-peer queue state. Encrypted chunk delivery uses a shared bounded three-worker pool, with retryable queue entries. A 30-second anti-entropy pass and the dashboard's manual sync discover peer manifests, verify/fetch missing ciphertext chunks, and register complete metadata.

## Setup and run

Requirements: Node.js 20+, Go 1.26.5+, and a Tailscale account for mesh operation.

Install and build the TypeScript application from the project root:

```powershell
npm install
npm run typecheck
npm run build
npm test
```

Run both processes in separate terminals. Start the sidecar from its module directory:

```powershell
Set-Location sidecar
go run .
```

Then start Express from the project root:

```powershell
npm run dev
```

Open the dashboard at **http://127.0.0.1:8080**. The local Express listener defaults to `127.0.0.1:8080`; the sidecar control API is bound to `127.0.0.1:8765`; private tailnet transport listens on port `9000` and forwards to Express.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8080` | Express local listener and sidecar's local forwarding target |
| `STORAGE_DIR` | `.auracloud_data` | Manifest database, chunk directory, and recovery salt |
| `TAILSCALE_AUTHKEY` | empty | Optional tsnet pre-authentication key; otherwise use its login URL |
| `TSNET_HOSTNAME` | `auracloud-node` | Tailnet device name; use a unique value per node |
| `TSNET_DIR` | `.auracloud_data/tsnet` | Persistent tsnet identity directory; use a separate directory per node |
| `TSNET_CONTROL_ADDR` | `127.0.0.1:8765` | Sidecar control listener; keep loopback-only |
| `TSNET_CONTROL_URL` | `http://127.0.0.1:8765` | Control endpoint used by Express |
| `TSNET_MESH_PORT` | `9000` | Private tailnet listener port |
| `TSNET_EPHEMERAL` | `false` | Register this tailnet node as ephemeral when `true` |

Store the recovery salt with the passphrase. The server keeps the derived key only in memory while unlocked; `POST /api/v1/vault/lock` clears it. Do not expose the local application or sidecar control port to other hosts.

## REST API

- Vault: `GET /api/v1/vault/status`, `POST /api/v1/vault/unlock`, `POST /api/v1/vault/lock`
- Files: `GET /api/v1/files`, `POST /api/v1/files/upload`, `GET /api/v1/files/download/:id`, `DELETE /api/v1/files/delete/:id`
- Node and sync: `GET /api/v1/node/status`, `GET /api/v1/sync/status`, `POST /api/v1/mesh/sync`
- Peer transport: `POST /api/v1/chunks/receive`, `POST /api/v1/manifest/sync`, `GET /api/v1/mesh/manifest`, `GET /api/v1/mesh/chunks/:cid`

## Benchmarks

There were no benchmark tests in the cleaned source tree. The new script generates a temporary source fixture, then reports fixture generation separately from the measured local stages: chunk reads, AES-GCM plus SHA-256, encrypted disk writes, SQLite manifest registration, total local throughput, and local CID/GCM integrity verification. It streams one chunk at a time to keep memory use bounded. Default sizes are 10, 50, 100, 250, 500, and 1,024 MiB; sizes are configurable in MiB.

Run a small local benchmark:

```powershell
npm run benchmark -- --sizes=10,50
```

Run the full default size list:

```powershell
npm run benchmark
```

For mesh transfer timing and remote read-back integrity checks, start both local processes and provide an online peer's Tailscale IPv4 address:

```powershell
npm run benchmark -- --sizes=10,50 --peer-ip=100.64.0.2
```

The peer option uploads a uniquely identified benchmark file and encrypted chunks, reads the chunks back to verify SHA-256 and AES-GCM, then deletes the temporary peer manifest/chunks. Transfer time includes chunk and manifest posts; transfer throughput uses plaintext payload MiB divided by that time, excluding HTTP and base64 overhead. Remote verification time is reported separately. Without a peer address, transfer columns report `NA` and `not-configured`. Fixture generation is excluded from local ingestion throughput; one Argon2id derivation is reported separately for each size.

## Verification status

TypeScript typechecking/build, unit tests for cryptography, chunk sizing, SQLite manifests, the worker bound, and anti-entropy, plus local API upload/download checks have been run. The transfer benchmark was also exercised against a local receiver through a mock sidecar control endpoint; this verifies the benchmark and peer HTTP flow, but does not measure WireGuard/Tailscale. Live multi-node Tailscale peer replication and a transfer benchmark across the tailnet have **not** been verified end-to-end; they require two authenticated nodes on the same tailnet.

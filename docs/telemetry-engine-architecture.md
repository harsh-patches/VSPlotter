# Telemetry engine architecture (summary)

Vision for a long-running **device gateway / telemetry broker** daemon. The GUI (Electron, Qt, browser, or VSPlotter) is a **client**, not the owner of devices or recording.

> Status: design summary (not an implemented VSPlotter feature). Contracts and names below are directional.

---

## 1. Product center

**Core product:** a daemon (working name `telemetryd`) whose job is to:

1. Manage live **streams** from many devices / interfaces  
2. **Record** selected streams to disk (including headless)  
3. **Decode** raw streams into structured sample batches  
4. **Fan out** live data to one or more local or remote displays  

**Not the core product:** a single desktop UI framework. Electron, Qt, browser, and VSPlotter are interchangeable subscribers.

```text
Qt / Electron / Browser / VSPlotter / CLI
        │ gRPC (control, config, status, record)
        │ WebSocket (live sample batches)
        ▼
┌─────────────────────────────────────┐
│            telemetryd (Engine)      │
│  capture bus · recorder · decode ·  │
│  session / metrics                  │
└─────────────────────────────────────┘
        ▲                ▲
   reader plugins   decoder plugins
```

**Hard rules**

| Rule | Why |
|---|---|
| Only **reader plugins** open devices | One owner per interface; no UI/device races |
| **Recorder** tees **raw** (pre-decode) | Full-fidelity archive independent of decode/UI |
| **Decoders** never open devices | Same decoder works on live + replay |
| **Displays** never open devices | Multi-viewer + headless record just work |

---

## 2. Requirements (condensed)

| Area | Requirement |
|---|---|
| Interfaces | Many concurrent readers (serial, Ethernet, proprietary SDKs, …) |
| Extensibility | Users add **reader** and **decoder** plugins **without rebuilding** the engine |
| Performance | Hot paths must stay lightweight; trusted fast-path plugins allowed |
| Recording | Agnostic to device type; per-stream select; naming control; active feedback |
| Decode | Agnostic to device and display; user-replaceable |
| Displays | Common subscribe + config API; local and remote; multiple clients at once |
| Language | Edges (plugins/clients) language-neutral; **one** language for the daemon core |

---

## 3. Control plane vs data plane

| Plane | Transport | Use |
|---|---|---|
| **Control** | **gRPC** (+ protobuf) | Open/close streams, bind decoder, start/stop record, naming, status, schema |
| **Live data** | **WebSocket** (binary batches) | Decoded (or optionally raw) sample fan-out to displays |

- **Headless recording** uses **gRPC/CLI only** — WebSockets are not required.  
- Remote display = same contracts with `wss://` / remote gRPC host.  
- Optional later: gRPC between internal workers; not required for v1 clients.

---

## 4. Pipeline inside the engine

```text
Device
  → Reader plugin          [raw frames + ingress timestamps]
  → Raw stream bus
       ├─→ Built-in recorder     → session files on disk
       └─→ Decoder plugin(s)     → columnar batches (e.g. Arrow IPC)
              └─→ Live fan-out   → WebSocket subscribers
              └─→ Optional normalized export
```

**Built-in recorder (not a user plugin):** first-party, always available, controlled via gRPC (`StartRecording` / `StopRecording` / status). User plugins may later add *export formats*; they do not own the critical raw tee.

**Multi-stream:** users select which streams to record; naming templates are engine-side (session metadata + feedback over gRPC).

---

## 5. How the engine manages plugins (threads / processes / IPC)

This is the critical isolation boundary. The engine **owns lifecycle**; plugins **own device I/O or decode logic**.

### 5.1 Two hosting models

| Model | Where the plugin runs | Default for | Crash impact |
|---|---|---|---|
| **Out-of-process** | Child process supervised by `telemetryd` | **User-provided** readers/decoders | Plugin dies; engine + other streams survive |
| **In-process** | Thread(s) / tasks inside `telemetryd` via **C ABI** `.so` / `.dll` | **Trusted / first-party** high-rate plugins | Can take down the daemon — restricted install path |

**Why out-of-process by default**

- Untrusted device SDKs (vendor DLLs, Python, experimental code) crash in isolation.  
- Users ship plugins in Rust, C++, Python, etc., without linking into the engine binary.  
- Slightly more overhead than in-process — acceptable for most lab rates.

**Why in-process exists**

- Minimum latency and copies for certified high-rate interfaces.  
- Same *logical* plugin API; different loader (dynamic library vs process).

### 5.2 Threading roles *inside* the daemon (always present)

Regardless of whether a plugin is out-of-process or in-process, `telemetryd` keeps dedicated roles so capture never waits on disk or UI:

| Role | Typical threading | Responsibility |
|---|---|---|
| **Supervisor / control** | Async runtime (or control thread) | gRPC, session state, plugin spawn/kill, health |
| **Per-stream ingest host** | One task/thread per active reader | Pull raw frames from plugin IPC (or in-proc queue); push onto raw bus |
| **Recorder** | Dedicated I/O thread(s) | Drain raw bus → disk; never blocks ingest |
| **Decode host** | 1..N worker threads/tasks | Feed decoder plugins; scale with CPU |
| **Live fan-out** | Writer task per WebSocket subscriber | Apply backpressure / decimate live; never starve record |

**Invariant:** capture/ingest must not block on disk or on slow displays. Use **bounded queues** with explicit drop/coalesce counters, exposed on the gRPC status API.

```text
                    telemetryd process
┌──────────────────────────────────────────────────────────┐
│  gRPC supervisor                                         │
│       │ spawn/supervise                                  │
│       ▼                                                  │
│  ingest host ──► raw bus ──┬──► recorder I/O thread      │
│                            └──► decode workers ──► WS    │
└──────────────────────────────────────────────────────────┘
         ▲ IPC                         ▲ IPC
   reader child proc              decoder child proc
   (or in-proc .so)               (or in-proc .so)
```

### 5.3 Reader plugin lifecycle (device / interface)

```text
gRPC StartStream(reader_id, options)
  → engine resolves plugin manifest
  → spawn child process  OR  load trusted .so
  → open IPC channel (see §5.5)
  → assign stream_id, timestamp policy, buffer limits
  → ingest host loop: plugin → raw bus
  → heartbeat / restart policy
  → on StopStream or crash: close device, drain/flush record, publish fault status
```

Rules:

- **One reader instance per device/port** — exclusive ownership of the OS handle.  
- Engine timestamps ingress (or accepts plugin timestamps under a documented clock policy).  
- Out-of-proc crash → stream marked faulted; optional supervised restart; open recordings close cleanly.

### 5.4 Decoder plugin lifecycle

```text
gRPC BindDecoder(stream_id, decoder_id, options)
  → spawn/load decoder
  → decode host feeds raw frames for that stream_id
  → plugin returns columnar batches + schema
  → schema published on control plane; batches on WS fan-out
```

Rules:

- Decoders are **bound per stream (or session)**, not per display.  
- Same decoder API for **live** and **file replay** (replay injects raw into the same bus).  
- Decoders **never** open devices.

### 5.5 Sockets vs shared memory — recommendation

| Mechanism | Use when | Why |
|---|---|---|
| **Local sockets** (Unix domain socket, or TCP `127.0.0.1`) / **length-prefixed stdio** | **Default for all out-of-process plugins** | Simple, portable, debuggable; works across privilege / language boundaries; natural framing (same mental model as gRPC); good enough for typical telemetry rates |
| **In-process queues** (no socket, no SHM) | Trusted **in-process** C ABI plugins | First real “zero-copy-ish” fast path; no IPC serialization |
| **Shared memory** (ring buffer + futex / eventfd / named SHM) | **Optional later** for a measured high-rate local reader↔engine pair | Fewest copies and lowest latency, but harder to secure, version, and make portable (POSIX vs Windows); easy to get wrong under backpressure |
| **Network sockets (`wss` / remote gRPC)** | Remote displays or remote engine | Same client API as local; TLS + token off-localhost |

**Decision for v1**

1. **Use sockets (prefer Unix domain sockets on Linux/macOS; localhost TCP or stdio as fallbacks) for user plugins.**  
2. **Do not use shared memory for the default plugin protocol.** Complexity and safety cost dominate until profiling proves IPC is the bottleneck.  
3. **Prefer in-process C ABI** before inventing SHM — that already removes the socket hop for trusted plugins.  
4. **Add a shared-memory ring only as a later optimization**, behind the *same* logical stream API, for a specific high-rate path.  
5. **Displays always use WebSocket** — never SHM into Qt/Electron/browser — so local and remote clients stay identical.

```text
User plugin (default)     Trusted hot plugin        Display clients
     │                         │                         │
  UDS / TCP / stdio         in-process queues          WebSocket
     │                         │                         │
     └────────────►  telemetryd raw/decode bus  ◄────────┘
                           ▲
                           │ later only, if measured:
                           │ SHM ring (local trusted)
```

**Why not SHM first?** Shared memory couples address layout, endianness, lifetime of mappings, and wake-up primitives across processes. Sockets give you backpressure and framing for free; SHM requires you to reinvent that carefully. Start with sockets; graduate when rates demand it.

---

## 6. Extensibility (readers & decoders)

**SDK shape**

- Manifest (`id`, `version`, `api_version`, match rules, capabilities).  
- Logical API: `create` / `destroy` / `push` or `read` / `poll` / `get_schema` / `set_options`.  
- **C ABI** for in-process; **same messages over socket/stdio** for out-of-process.  
- Examples in Rust and C++; other languages via C FFI or out-of-proc hosts.

**Discovery:** bundled dir + user dir (e.g. `~/.telemetry/decoders`, `…/readers`).

**Safety:** user plugins out-of-process by default; optional “trusted in-process” install path.

---

## 7. Clients (displays)

All clients speak the same contracts:

| Client | Role |
|---|---|
| Qt | High-perf local operator UI |
| Electron | Packaged cross-platform app |
| Browser | Remote / kiosk view |
| VSPlotter | Analysis-oriented subscriber |
| `telemetryctl` | Headless control & record |

Multiple clients may subscribe to the same stream simultaneously. They share **protobuf + stream schema**, not UI code.

---

## 8. Recommended tech stack (summary)

| Component | Choice | Notes |
|---|---|---|
| Daemon core | **Rust** (or C++ if org-standard) | Single binary; own threads + plugin supervisor |
| Control API | **gRPC** + protobuf | Language-neutral |
| Live data | **WebSocket** + columnar binary (e.g. Arrow IPC) | Local + remote displays |
| Recorder | **Built into daemon** | Raw tee; gRPC control |
| User plugins | **Out-of-proc + socket/stdio**; optional in-proc C ABI | Perf vs safety dial |
| Plugin fast IPC later | Shared memory rings | Only if measured need |
| Qt / Electron / browser / VSPlotter | Thin clients | No device ownership |

---

## 9. Deployment modes (user mental model)

Users manage **one Engine**, not a microservice mesh.

| Mode | What runs |
|---|---|
| Desktop | App auto-starts local `telemetryd` |
| Bench / lab | One engine; many displays connect |
| Headless | `telemetryctl` + engine; record to disk; no WS clients |
| Remote | Engine on host; clients use host address + token |

---

## 10. Phased delivery

1. Daemon + gRPC + WS + built-in recorder + one file/UDP reader + one decoder  
2. Out-of-process plugin SDK (readers + decoders) + manifests  
3. Multi-stream record select, naming templates, rich status  
4. In-process C ABI fast path  
5. Shared-memory plugin transport only if profiling demands it  
6. First-class Qt / Electron / VSPlotter clients  

---

## 11. Bottom line

- **Daemon-centric** telemetry broker with **gRPC control**, **WebSocket live data**, and a **built-in raw recorder**.  
- **Reader/decoder plugins** are user-extensible without rebuilding the engine.  
- **Default:** out-of-process plugins over **local sockets (or stdio)**; engine hosts ingest/record/decode/fan-out on dedicated threads.  
- **Trusted speed:** in-process C ABI + in-memory queues.  
- **Shared memory:** later optimization only — not the v1 plugin transport.  
- **Displays are disposable clients** — Qt, Electron, browser, and VSPlotter can all subscribe at once.

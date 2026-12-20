# GGE Distributed Processing Architecture

## Runtime boundaries

GGE is split into independent runtime roles. The browser editor, interactive graphics renderer, application API, CPU job workers, GPU job workers, and optional remote-rendering service are separate workloads.

| Role | Responsibility | Execution |
|---|---|---|
| Editor application | Workspace, UI, input, project and asset management | Browser main thread |
| Interactive graphics | Input-coupled viewport rendering | Local device GPU |
| Browser preparation | Lightweight asset-header inspection before upload | Dedicated module Web Worker |
| Application API | Sessions, projects, authorization, job admission and SSE | Node web service |
| Durable queue | Retryable, leased jobs and worker heartbeats | PostgreSQL |
| CPU workers | Validation, inspection, indexing, import preparation and CPU transformations | Independent Node worker processes |
| GPU workers | Texture generation, mesh processing, environment/light baking and accelerator jobs | Independently deployed GPU runtime |
| Artifact storage | Source assets, intermediate data, generated artifacts and build outputs | S3-compatible object storage |
| Remote rendering (optional) | Entire viewport rendered on a remote GPU and streamed to the browser | Separate WebRTC media/signaling deployment |

Interactive rendering remains local by default. A slow or unavailable worker must not block the editor or its local renderer. Jobs are durable and can wait while the appropriate worker pool is offline.

## Graphics backend invariants

WebGPU and WebGL 2 remain separate first-class graphics backends. This distributed platform does not replace, wrap, or downgrade either renderer.

- The WebGPU renderer retains native compute, storage, GPU-driven work scheduling and backend-specific resource management.
- The WebGL 2 renderer retains its independent GLSL/raster pipeline and its own render-target, texture, transform-feedback and CPU/GPU scheduling strategies.
- Server-side GPU processing is a separate service contract. It must not assume that Node.js has browser WebGPU or that a WebGPU-only algorithm can run on a WebGL 2 device.
- Shared project/asset semantics do not imply shared GPU implementation details.
- Moving work to another device is not permission to reduce render scale, precision, samples, geometry, lighting, shadow quality, effects or motion quality.

The active browser backend is still selected and initialized by the existing graphics runtime. The processing platform intentionally does not modify either renderer's startup or shader path.

## Durable job protocol

The PostgreSQL-backed queue uses row locking with SKIP LOCKED to let multiple independent processes claim work safely. Jobs carry a queue (cpu or gpu), priority, availability time, attempt limit, lease owner and progress. Workers refresh leases and heartbeat rows. A worker that disappears cannot permanently strand its running jobs: expired leases are returned to the queue, or failed after the attempt limit.

Built-in CPU job kinds are project.validate, asset.analyze and asset.inspect.

GPU adapter job contracts are mesh.optimize, texture.generate, environment.bake and lightmap.bake. GPU jobs remain queued until a GPU worker with a compatible adapter is online. The engine does not pretend that a CPU worker or a browser WebGL context is a GPU bake cluster.

A GPU worker adapter is an independently deployed Node module that exports createGpuWorkerAdapter({ env }). The returned adapter exposes capabilities (optionally including a jobKinds array) and either processJob({ job, artifacts, signal, reportProgress, capabilities }) or a handlers object keyed by job kind. Workers only claim GPU jobs advertised by their adapter, so specialized GPU pools do not consume unsupported work. It should use a native accelerator stack appropriate to its host (for example Vulkan or CUDA) and must validate output artifacts before returning. Browser WebGPU and WebGL 2 renderer code must not be imported as a substitute for a native server accelerator runtime.

## Asset lifecycle

1. The editor registers asset metadata with POST /api/projects/:projectId/assets.
3. The API returns a same-origin upload endpoint. The browser streams the binary body without base64 encoding and without loading the complete file into JavaScript memory.
4. The API streams the body to the configured artifact store and enforces the declared size while streaming.
4. Metadata is marked ready and an asset.inspect CPU job is queued.
6. Workers read source and generated objects from artifact storage. PostgreSQL stores identity, ownership, state and metadata—not binary asset payloads.
7. Generated artifacts use stable object keys and are referenced by job results and asset records.

Local development uses .data/objects. Production requires an S3-compatible bucket (GGE_S3_BUCKET, region, endpoint and credentials). The current upload route is same-origin and streams through the API, so bucket CORS is not required.

## Deployment

The Render Blueprint defines a Node web service (npm start) for the API/editor and realtime events, plus a separate CPU background worker (npm run worker:cpu) consuming PostgreSQL jobs. Shared PostgreSQL and S3-compatible storage credentials must be configured in both services. Initialize the schema using npm run db:migrate.

Do not create or assume a database or bucket automatically. Supply a durable PostgreSQL connection string and object-storage credentials through the deployment dashboard. The worker plan is a separately billable service; review its plan before syncing the Blueprint.

GPU workers are intentionally not bound to an ordinary CPU background-worker service. Deploy npm run worker:gpu on a GPU-capable host, provide the same database and object-store configuration, and set GGE_GPU_ADAPTER_MODULE to the provider's adapter module. A GPU instance/provider is not provisioned by this repository change.

## Remote rendering boundary

Remote rendering is optional and distinct from background asset jobs. It requires a GPU renderer process, an authenticated session/signaling gateway, WebRTC transport, hardware video encoding, ICE/STUN/TURN connectivity and client-side input forwarding. It is not enabled by default and is not claimed as deployed by the current application. The local WebGPU and WebGL 2 renderer remains the normal interactive path until a remote-render provider and its media infrastructure are separately configured and validated.

## Operational requirements

- Use durable PostgreSQL and S3-compatible object storage in production.
- Keep secrets in deployment environment variables; never commit them.
- Monitor /api/health for API, storage and CPU/GPU worker presence.
- Configure worker concurrency according to memory and accelerator limits.
- Add workload-specific adapter tests, reference output comparisons, failure injection and performance measurements before advertising any GPU transformation as production-ready.
- Keep source assets immutable; publish generated output as new versioned artifacts.
- Add explicit cancellation and cleanup workflows for large generated artifacts before exposing them in the editor.

## Current implementation boundary

The application API, PostgreSQL worker lease/heartbeat protocol, separate CPU worker process, CPU validation/inspection handlers, streamed artifact storage adapters, and GPU adapter contract are implemented by this platform layer. Actual high-fidelity GPU baking/optimization algorithms must be supplied by and validated on the target GPU runtime. The optional full remote-rendering/WebRTC service is an independent deployment boundary and is not included in this runtime layer.

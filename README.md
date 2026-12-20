# Graphics Game Engine

GGE is a browser-based 3D editor and real-time graphics engine. WebGPU and WebGL 2 are independent first-class renderers; neither is a downgraded fallback for the other.

## Architecture

The application and its heavy processing workloads are separate runtimes:

- The browser owns the editor, input, project workspace and interactive local viewport.
- WebGPU and WebGL 2 render independently on the user's device. Rendering is not routed through the CPU worker.
- The Node web service owns project APIs, sessions and realtime events.
- PostgreSQL stores projects, durable jobs, asset metadata and worker leases.
- Separate CPU worker processes claim CPU jobs from PostgreSQL.
- GPU worker processes run on separately provisioned accelerator hosts through an explicit adapter contract.
- Source assets and generated artifacts live in S3-compatible object storage. Local development uses an atomic filesystem-backed artifact store.
- Full remote viewport rendering is an optional, separate WebRTC service and is not enabled by default.

See [docs/DISTRIBUTED_ARCHITECTURE.md](docs/DISTRIBUTED_ARCHITECTURE.md) for the runtime boundaries, queue protocol, deployment configuration and current implementation limits. See [docs/GRAPHICS_BACKENDS.md](docs/GRAPHICS_BACKENDS.md) for the graphics quality and backend independence requirements.

## Development

Requires Node.js 22 or newer.

```bash
npm install
npm run dev
```

The Node application server serves the Vite editor at http://localhost:5173.

Run tests and build:

```bash
npm test
npm run build
```

## Durable services

To use PostgreSQL locally, set DATABASE_URL, initialize the schema and start the application:

```bash
npm run db:migrate
npm run dev
```

Without DATABASE_URL, development uses .data/projects.json for local project persistence. This local mode does not pretend to provide a durable distributed job queue.

Run the CPU worker in a separate process after migrations:

```bash
npm run worker:cpu
```

Production jobs are durable even when a worker is offline. A worker claims work using PostgreSQL row locking, renews its lease, reports progress through PostgreSQL notifications and retries retryable failures. Expired leases are recovered after worker loss.

## Asset storage

Local development stores binary assets beneath .data/objects. The asset HTTP API and durable inspection jobs additionally require PostgreSQL; the local JSON project store alone does not provide the metadata/queue required by the asset endpoints. Production requires an S3-compatible bucket:

- GGE_S3_BUCKET
- GGE_S3_REGION
- GGE_S3_ENDPOINT (when required by the provider)
- GGE_S3_ACCESS_KEY_ID
- GGE_S3_SECRET_ACCESS_KEY

The editor registers asset metadata, then streams binary data to a same-origin upload endpoint. The server streams it directly to artifact storage; it does not base64-encode the file or place binary content inside PostgreSQL. Asset inspection is queued after a successful upload.

The configured maximum asset size defaults to 2 GiB and can be changed with GGE_MAX_ASSET_BYTES.

## GPU worker adapter

The repository defines the separate GPU worker lifecycle and job contract. It does not bundle or provision a GPU machine or claim that an arbitrary Node host has a GPU.

Deploy npm run worker:gpu on a GPU-capable host, give it the same DATABASE_URL and object-store configuration, and set GGE_GPU_ADAPTER_MODULE to an absolute path to a module exporting createGpuWorkerAdapter({ env }). The adapter must expose capabilities (optionally including a jobKinds array) and implement processJob or individual handlers for mesh.optimize, texture.generate, environment.bake and lightmap.bake. GPU workers only claim the job kinds their adapter advertises.

The adapter is responsible for selecting and validating its native accelerator runtime (for example Vulkan or CUDA), preserving asset correctness and producing output artifacts. A GPU job remains queued until a matching GPU worker is online.

## API

- GET /api/health — application, artifact-storage and CPU/GPU worker presence.
- GET /api/session — establishes a signed guest session.
- GET /api/projects and POST /api/projects — list and create projects.
- GET /api/projects/:id, PUT /api/projects/:id, DELETE /api/projects/:id — retrieve, revision-checked update and delete.
- GET /api/projects/:id/assets and POST /api/projects/:id/assets — list and register project assets.
- PUT /api/assets/:id/content — stream an asset upload.
- GET /api/assets/:id/content — download an owned asset.
- POST /api/projects/:id/jobs — enqueue supported CPU or GPU work.
- GET /api/jobs/:id — inspect job state.
- GET /api/events — same-origin Server-Sent Events.

Guest sessions scope projects and assets to the current browser. User registration, account recovery and cross-device identity are not included in this platform layer.

## Render

The Blueprint defines a Node web service and a separate CPU background worker. Both services must use the same durable DATABASE_URL and S3-compatible object-store settings. Run npm run db:migrate after provisioning PostgreSQL and before relying on the worker.

The CPU worker uses a separately billable Render worker plan. Review the plan and provide the required environment variables before syncing the Blueprint. This repository change does not create or provision PostgreSQL, a bucket, a GPU host or a remote-render service.

GPU workers must be deployed separately to an accelerator-capable provider. Full remote viewport streaming requires its own GPU renderer, authenticated WebRTC signaling, media encoding and ICE/TURN infrastructure; it is not claimed as implemented or active here.

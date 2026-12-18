# GGE — Graphics Game Engine

AETHER ENGINE is the editor/runtime identity for GGE (Graphics Game Engine).

GGE is a new WebGPU-first graphics engine built on a fixed baseline:
- ECS for simulation and scene ownership.
- Three.js r187 (`three@0.187.0`) as the WebGPU renderer and scene foundation.
- WebGPU only. WebGL fallback is explicitly disabled.
- WGSL and Three.js Shading Language (TSL) for GPU programs.
- Modular graphics systems and a dependency-aware render graph.

The existing AETHER ENGINE HTML entry point and visual identity are retained. The repository starts without inherited application CSS or UI assets; those should be brought across when the existing site files are provided rather than recreated by guesswork.

## Requirements

- Node.js 20.19+ or 22.12+
- A browser with WebGPU enabled
- A GPU adapter supported by that browser

## Development

```bash
npm install
npm run dev
```

Build and tests:

```bash
npm run build
npm test
```

## Current implementation status

The first graphics foundation establishes strict WebGPU device creation, explicit capability reporting, an ECS runtime, a validated render-graph scheduler, transient-resource lifetime analysis, plugin registration, resource disposal, and a physically based showcase scene.

Advanced rendering features such as DDGI, SSGI, virtual shadow maps, temporal upscaling, software ray tracing, and GPU-driven visibility are roadmap items until implemented and verified. They are not advertised as complete.

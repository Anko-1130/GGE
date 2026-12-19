# GGE

**Graphics Game Engine** — editor/runtime.

Fixed stack: ECS, Three.js r187, strict WebGPU, WGSL/TSL. WebGL fallback is disabled.

## Development

```bash
npm install
npm run dev
npm test
```

Requires Node.js 20.19+ and a WebGPU-capable browser. See [graphics architecture](docs/GRAPHICS.md).

## Deploy to Render

GGE is a browser-side WebGPU application, so deploy it as a **Render Static Site**, not a Node web service. The repository includes `render.yaml` with the deployment settings.

1. In Render, choose **New → Blueprint** and connect this GitHub repository.
2. Render detects `render.yaml` and creates the static site.
3. The build command is `npm install && npm run build`; the published directory is `dist`.
4. Open the generated HTTPS URL in a browser that supports WebGPU.

Render serves the built files over HTTPS; the 3D renderer runs in each visitor's browser and uses that device's GPU. No GPU instance or persistent Node server is required.

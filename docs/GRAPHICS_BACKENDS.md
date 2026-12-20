# GGE Graphics Backend Doctrine

## 1. The principle: uncompromising coexistence

GGE pursues the highest practical combination of visual fidelity, motion quality, responsiveness, stability and runtime efficiency. "Optimization" does not mean lowering the rendering ambition until a frame-rate target is met. The engineering objective is to make the same intended image and experience cost less to produce.

WebGPU and WebGL 2 are independent, first-class backends. Neither is a compatibility afterthought, a port of the other, or a ceiling on the other's development.

- **WebGPU must keep advancing.** GGE should continue to exploit compute workloads, storage resources, modern synchronization, GPU-driven work submission and other capabilities exposed by WebGPU.
- **WebGL 2 must be pushed to its own limits.** GGE should use carefully designed raster pipelines, GLSL, render-to-texture computation, multiple render targets, instancing, transform feedback and CPU/GPU work partitioning where they are the best fit.
- **Neither backend waits for the other.** Each can receive its own algorithmic improvements, shader specialization, resource strategy and performance work.
- **The shared engine layer carries intent, not backend mechanics.** Scene semantics, materials, lights, cameras, animation, asset identity and project data can be shared. Command encoding, shader code, resource allocation, pass scheduling and synchronization remain backend-native.

The ambition is for WebGL 2 to reach WebGPU-class visual results and, in workloads where its rendering model is a better fit, to match or exceed its measured performance. This is an engineering target to investigate and prove per workload, not a universal claim that WebGL 2 has capabilities that the WebGL API does not expose. WebGPU must continue to move forward rather than being frozen at a parity point.

## 2. Non-negotiable visual and motion invariants

Performance work must preserve the intended output. The following are not acceptable as generic ways to make a backend faster:

- Reducing viewport render resolution, pixel count, render scale, default Bloom/GTAO effect resolution or display refresh/motion quality to reach an FPS target.
- Silently reducing shader precision, HDR range, color gamut, bit depth, texture fidelity or material response.
- Reducing shadow map resolution, shadow cascades, reflection fidelity, lighting quality, geometry fidelity or animation update quality as a backend fallback.
- Disabling visual features, reducing sample counts or substituting a visibly weaker approximation solely because a frame is expensive.
- Automatically changing a project's visual-quality settings without an explicit user decision.

A backend must not claim feature parity if it silently drops a feature. When an API lacks a direct facility, implement an independent backend-native method that preserves the feature's visual intent and validated quality. If an equivalent implementation is not ready, report the capability honestly rather than quietly degrading output.

Algorithmic approximations are permitted only when they are part of the intended rendering design and their visual, temporal and numerical error is characterized against a reference. They must not be introduced as hidden emergency quality reductions.

## 3. Quality-preserving optimization order

Optimize the work and data flow before changing the image:

1. **Remove redundant CPU work:** avoid repeated scene traversal, duplicate calculations, unnecessary object allocation, avoidable garbage collection and redundant material/state updates.
2. **Reduce submission overhead:** batch compatible work, instance repeated geometry, sort state changes, cache pipeline/material bindings and reduce redundant draw submission without removing visible content.
3. **Improve visibility structures:** use spatial hierarchies, frustum tests, occlusion tests and conservative bounds. Culling must not reject visible geometry.
4. **Improve data locality and transfer:** pack data for the backend, update only changed ranges, avoid unnecessary readback and round trips, and reuse allocations with explicit ownership.
5. **Improve scheduling:** overlap independent CPU preparation and GPU work where safe; compile/prewarm shaders asynchronously; avoid blocking the main thread.
6. **Optimize equivalent shader math:** reduce divergent work, redundant texture fetches and unnecessary intermediate values while preserving required precision, color behavior and measured output.
7. **Improve pass/resource lifetime:** reuse compatible resources, alias transient allocations only when lifetimes prove it safe, fuse passes only when dependencies and output are unchanged, and dispose resources deterministically.
8. **Measure before and after:** retain image-quality checks alongside frame-time, memory and responsiveness measurements.

LOD and hierarchical representations are valid when selected using conservative screen-space error and preserve the required visible result at the target view. They are not a blanket license to replace detailed assets with lower-quality content. Cache reuse and temporal reuse must be validated for disocclusion, ghosting, motion vectors and scene changes.

## 4. Backend-native implementation guidance

### WebGPU

Use WebGPU's compute and storage model where it genuinely improves the workload. Keep GPU-driven culling, visibility compaction, clustered assignment, reservoir updates, path tracing and other compute-intensive paths native to this backend. Continue optimizing shader compilation, pipeline reuse, resource barriers/lifetimes, upload batching and asynchronous execution.

Do not simplify the WebGPU path merely to make the WebGL implementation easier.

### WebGL 2

Build a distinct WebGL 2 renderer and graphics stack. Use GLSL ES 3.00 shaders and techniques appropriate to the API, such as:

- Full-screen and geometry raster passes with ping-pong render targets.
- Multiple render targets for G-buffer and packed per-pixel data where supported.
- Float/half-float render targets only after checking the required extensions and framebuffer completeness.
- Texture-backed structured data with explicit layouts and validated precision.
- Instanced rendering and transform feedback where they provide a sound fit.
- CPU-built spatial structures and conservative visibility preparation where the API does not offer an equivalent GPU primitive.
- Backend-owned shader variants, render-target formats, state caching and context-loss recovery.

WebGL extensions are optional capabilities, not guarantees. Detect them, validate actual framebuffer/pipeline creation, and report the active feature set. Do not infer float renderability from the existence of a texture format alone.

WebGL 2 has no core compute shader, storage-buffer or indirect-draw API equivalent to WebGPU. Its replacement techniques must be purpose-designed, profiled and validated. A fragment pass or texture-based algorithm is not automatically faster: measure bandwidth, render-target traffic, synchronization and CPU submission cost on target classes.

## 5. Quality and performance validation

Every substantial backend feature should be checked against controlled reference scenes and inputs. Tests should cover:

### Image and color
- Identical output dimensions and pixel coverage for equivalent viewport settings.
- Scene-linear radiance behavior, HDR headroom, exposure and display-transform behavior.
- Material response: energy conservation, Fresnel, roughness, metalness, transmission and texture interpretation.
- Reference comparisons using numerical error and perceptual color metrics. Do not rely on a single aggregate image score that can hide localized failures.

### Temporal and motion
- Stable animation delta handling and consistent motion at different refresh rates.
- Temporal history invalidation on camera cuts, resize, material/lighting changes and disocclusion.
- Motion-vector correctness, ghosting, flicker, shimmer and temporal convergence.
- Input-to-visible-response latency and frame pacing, not only average FPS.

### Performance and stability
- CPU frame time and GPU frame time separately where timer-query support is available.
- Median and tail frame times (p50, p95 and p99), not just average FPS.
- Draw calls, state changes, geometry/triangle work, texture/buffer traffic and shader compilation stalls.
- GPU/CPU memory footprint, allocation churn, context loss and deterministic disposal.
- Cold-start, first-use shader compilation, asset loading and sustained workloads.

Performance claims must name the workload, browser/runtime, device class, backend, tested feature set and visual-quality settings. A backend should only be called faster when it produces a validated equivalent result under comparable conditions.

## 6. Feature parity and release gates

Maintain a backend feature matrix with at least these states: implemented, integrated, validated, unavailable and experimental. "Implemented" alone is not a parity claim.

A feature is ready for a backend when:

1. Its backend-native algorithm is implemented.
2. It is integrated into the real frame pipeline and resource lifecycle.
3. It produces the intended visual and temporal result against the reference.
4. Its performance and memory costs are measured.
5. Unsupported extensions, context loss and resource-creation failures are handled explicitly.

Backend selection must attempt to initialize the chosen implementation and its required rendering path, not merely detect an API. A failed WebGPU initialization may permit attempting WebGL 2, but the engine must never represent an uninitialized or partially functioning renderer as ready. Renderer changes must not alter project files, scene data or user quality settings.

## 7. Engineering commitment

GGE's reference point is not "good enough for a fallback." It is the highest quality and smoothest experience that can be engineered and demonstrated on each backend.

When a quality/performance conflict appears, first investigate the algorithm, data structures, scheduling, memory traffic, shader work and backend-specific implementation. Do not lower the visual target by default. Record the constraint, quantify it and continue engineering toward the full target.

**The goal is not to make one backend smaller so the other looks stronger. The goal is to make both stronger, independently, while preserving one uncompromising graphics ambition.**

## 8. Current WebGL implementation status

The first independent WebGL graphics path is being built as its own stack. The following code exists on the working PR branch; "implemented" here does not mean visually validated or production-ready.

### Implemented foundations
- `StrictWebGLRenderer`: creates and owns an actual WebGL 2 context, validates the renderer backend, handles context-loss events and disposes its context.
- `WebGLCapabilities`: reports texture/renderbuffer limits and checks optional float-render-target, anisotropic-filtering, timer-query and shader-compilation extensions.
- `WebGLHDRPipeline`: renders the scene to an RGBA16F scene-linear target and refuses to substitute an 8-bit target when `EXT_color_buffer_float` is unavailable. Multisample count is validated against the context; viewport dimensions are not reduced. Default selective bloom is full viewport resolution.
- `ACES2OutputTransformGLSL`: separate GLSL 3.00 fragment implementation of the Academy ACES 2 transform. It uses the same CPU-generated target parameters and padded 362-entry cusp, upper-hull and Reach-M data, uploaded through WebGL float textures and fetched explicitly. It has Rec.709, P3-D65 and Rec.2020 target support in the parameter path.
- `WebGLPhysicalMaterial`: constructs native `MeshPhysicalMaterial` instances through Three.js' WebGL GLSL renderer path, including supported metallic-roughness, IOR, clearcoat, sheen, anisotropy, iridescence and transmission properties.
- `WebGLParallaxOcclusion`: adds a backend-native GLSL parallax-occlusion path with the same 8–32 default view-ray traversal, interpolation, shared UV offsets across all supported surface maps, 16-step height-field self-shadowing and center-direction area-light approximation. It composes with Three.js WebGL CSM shader hooks and keeps geometric silhouettes and mesh shadow-map geometry unchanged. Optional micro-color and micro-roughness maps share the shifted parallax UV and retain independent texture transforms.
- `WebGLTemporalResolvePass`: provides a GLSL3 temporal resolve matching the WGSL pass contract: pixel-space motion reprojection, 3×3 current-neighborhood history clamping, alpha preservation and up to 0.97 history weight. It ping-pongs two full-viewport RGBA16F history targets and invalidates history on resize. Motion-vector production and integration into the active WebGL frame loop remain separate work; the resolver is not advertised as complete temporal AA until those are connected and validated.
- `WebGLMotionVectorPass`: generates full-resolution RGBA16F pixel-space motion vectors for camera motion and rigid object transforms using previous/current view-projection and model matrices. Previous clip positions are interpolated perspective-correctly and divided in the fragment stage. It explicitly marks skinned, active morph-target, batched and instanced geometry invalid rather than outputting fabricated zero motion. Deformation/instance history and integration with the active WebGL HDR/TAA frame graph remain outstanding.
- `WebGLDepthPyramidGenerator` and `WebGLHierarchicalSSRPass`: construct an explicit max-depth R32F mip pyramid using WebGL 2 render-to-texture passes and a scratch/copy sequence that avoids sampling a texture while one of its mips is attached. The independent GLSL SSR shader performs view-space reflection marching, hierarchical depth tests, fine-level hit validation, roughness rejection and edge/distance confidence into a full-resolution RGBA16F target. The pass is currently exposed as a backend-native graphics stage; feeding it a renderer-produced depth/normal/roughness G-buffer and compositing its radiance into the active WebGL PBR frame path are still integration work.
- `createWebGLLighting`: uses the WebGL-native CSM addon with practical cascades, fade, shadow-map sizing and texel-stabilized cascade fitting.
- `createWebGLShowcaseScene`: assembles a separate WebGL showcase using native WebGL materials, PMREM and CSM. It does not import WebGPU NodeMaterials or CSMShadowNode.
- `WebGLAtmospherePipeline`: independently generates RGBA16F transmittance (512×128, 96 integration steps), multiple-scattering (128×64, 48 directions × 12 path steps) and sky-view (1536×768, 96 integration steps) LUTs with GLSL 3.00 fragment passes. It preserves Rayleigh/Mie/ozone attenuation, first-/approximate second-order scattering, ground bounce, solar disc, stars, Milky Way structure, zodiacal light, airglow, aurora, pollution glow and phase-dependent lunar disc. The render-target textures stay GPU-resident; no full sky-image CPU readback is performed.
- `WebGLSH9Projector` performs exact equirectangular SH9 projection through a GPU fragment reduction pyramid, with exact per-row solid angles and the shared real-SH9 basis ordering. It reads back only the final nine RGB coefficient triplets (108 bytes), not the sky image. `WebGLAtmospherePipeline.projectDiffuseSH9()` exposes the coefficients on demand and releases the temporary reduction targets immediately afterward.
- `createWebGLShowcaseScene` initializes the independent atmosphere by default when no external sky texture is supplied, creates its PMREM environment and exposes parameter/time-of-day and on-demand SH9 accessors. The atmosphere sky LUT is integrated as the background and PMREM source.

- `WebGLSelectiveBloomPass`: isolates opt-in bloom objects on a dedicated object layer, injects a per-material GLSL radiance contribution scalar, extracts highlights with the same scene-linear soft-knee function, performs separable Gaussian blur into full-resolution RGBA16F targets, and combines bloom before the GLSL ACES 2 transform.
- The WebGL showcase marks its hero material with a 0.85 bloom contribution, matching the existing showcase's material-level bloom intent.
- `createWebGLLighting` now caches camera world/projection matrices and skips redundant CSM cascade updates while the camera remains unchanged. Shadow-map resolution and cascade count are preserved.
- CPU-only snow/ice geometry constructors are shared independently of either renderer; they do not contain backend GPU logic.

### Explicitly not yet integrated on WebGL
- POM and microdetail material shader paths. The WebGL material factory throws when these paths are requested rather than silently omitting them.
- A raster SSS implementation. Physical `sigmaA`, `sigmaS`, phase and thickness metadata is retained, but the current WebGL material reports raster SSS as not integrated.
- Raster SSS, skinned/morph/instanced motion-vector history and active TAA frame-loop integration, SSR G-buffer production and active HDR composition, DDGI material publication, ReSTIR, path tracing, GPU visibility compaction, froxel volumetrics, physical DoF/diffraction and physical lens-ghost passes.
- An integrated WebGL frame loop/editor runtime and automatic backend selection.

These are real parity gaps. They must be implemented with WebGL-native algorithms and integrated into the active scene/HDR pipeline before the WebGL backend can be promoted as a full GGE peer. In particular, no WebGPU-only validation plugin should be passed a WebGL context, and no unsupported WebGL feature should be made to appear ready by omitting it.

### Current validation status
- Node tests cover WebGL capability discovery, ACES 2 table packing, native physical material/POM contracts, bloom contribution masks, CSM matrix caching, atmosphere LUT/SH9 quality contracts, TAA history behavior and Hi-Z/SSR shader contracts.
- CI is expected to run the repository's complete test/build/Academy CTL gates on the pull request.
- GLSL compilation, framebuffer validation on actual browser implementations, image-difference comparison and sustained performance profiling are still outstanding. A successful JavaScript build alone does not validate the GPU shader or visual output.

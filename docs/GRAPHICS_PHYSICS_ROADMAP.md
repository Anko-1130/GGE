# GGE Physical Rendering Implementation

This document records the implemented WebGPU rendering paths and their integration contracts. It preserves the existing Three.js r187 GGX PBR, ACES 2, atmosphere LUTs, DDGI, CSM, RenderGraph and editor shell.

## 1. Light transport

### ReSTIR DI

The engine-owned `RestirDIPipeline` performs the complete direct-light reservoir path:

1. GPU candidate generation for directional, point and spot lights from packed per-pixel surface records.
2. Fresh weighted reservoir selection with proposal/target densities and bounded represented sample count.
3. Temporal reprojection and four-neighbor spatial reuse, re-evaluating the selected light under the current receiver and applying source reservoir weight/target/multiplicity normalization.
4. Selected-light visibility ray generation and scene TLAS/instanced BLAS traversal.
5. Visibility-aware GGX BRDF resolve.
6. Reprojection-aware temporal clamping and normal/position-aware denoising.
7. Linear HDR accumulation and output texture generation.

`Engine.createRestirDIPipeline()` creates the pipeline and `Engine.updateRestirDI()` publishes its output through the scene-linear HDR lighting binding. The caller supplies current surface/light buffers, reprojection and spatial-neighbor maps, and the packed scene BVH. The DI candidate set currently supports punctual/directional light records; it does not silently represent area lights as point lights.

### ReSTIR GI and PT

`RestirPathPipeline` has separate `gi` and `pt` modes. It generates primary/secondary path candidates, traverses the scene BVH, evaluates material-hit response and texture-array layers, records path-space candidate densities and radiance, selects reservoirs, performs temporal/spatial path reuse, traces visibility, resolves the selected contribution, denoises and accumulates a linear HDR output. The GI/PT bounce limit and candidate count are configurable. PT supports multi-bounce transport; GI uses the same path-space infrastructure with a shorter bounce budget.

`Engine.createRestirGIPipeline()`, `Engine.createRestirPTPipeline()` and `Engine.updateRestirPath()` expose the paths and bind their result to HDR. History reset and resource disposal are owned by the pipeline/engine lifecycle.

### Scene BVH and path tracing

The CPU scene builder creates per-mesh BLASes and a scene-level TLAS over transformed instances. Instance records contain local/world transforms, inverse transforms, material base and BLAS ranges. World-space bounds are built from transformed BLAS bounds; ray traversal transforms rays into local space and transforms geometric/shading normals back with the inverse transpose. The WGSL traversal resolves nearest triangle hits, barycentrics, UVs, material IDs and instance identity. Path tracing consumes the packed TLAS/BLAS buffers, material table, texture array and light table.

### Hierarchical SDF

Analytic SDF scenes support spheres, rounded boxes, capsules and tori. A conservative bounds hierarchy orders primitives into spatial leaves; CPU reference tracing and the WGSL pass skip nodes whose bounds cannot intersect the current ray interval. Primitive material IDs are retained through packing. SDF tracing is an explicit implicit-geometry query path; it does not replace triangle identity or pretend that an SDF approximation is a triangle BLAS.

## 2. Atmosphere and participating media

The existing planetary atmosphere LUTs remain the sky/environment model. The separate `FroxelPipeline` performs per-cell medium/light injection (HG phase, directional sun and directional/point/spot local lights), Beer-Lambert front-to-back integration and produces a 3D radiance/transmittance texture. The caller supplies medium coefficients and light visibility inputs.

`Engine.updateFroxels()` publishes the integrated volume and rebuilds the HDR pipeline binding. `HDRPipeline` samples the logarithmic depth slice and tile coordinate for each camera pixel and composites in-scattering plus scene radiance multiplied by transmittance before optical processing and ACES 2. The atmosphere contribution is not added a second time by the froxel stage.

## 3. Materials and micro-surface response

The layered material factory extends Three.js r187 `MeshPhysicalNodeMaterial` with the existing physical BRDF, clearcoat, sheen, anisotropy, iridescence, transmission/absorption, aligned texture maps and microdetail. POM uses one shared parallax UV for surface maps, view-dependent layer traversal, grazing-angle limits, interpolation and per-light heightfield self-shadowing. Rect-area-light self-shadowing uses a center-direction approximation. POM remains a heightfield representation: it does not change mesh silhouettes or cast inter-object geometric shadows; ordinary mesh shadow maps remain active.

For raster preview, r187 `MeshSSSNodeMaterial` provides the explicitly labelled direct-translucency approximation. The same material profile now carries physical `sigmaA`, `sigmaS`, phase anisotropy and thickness in `userData.ggePathTracingMaterial`. `packPathTracingMaterials()` and `uploadPathTracingMaterials()` accept these material instances directly. The path tracer's WGSL random-walk BSSRDF samples free-flight distances, absorption/scattering throughput, HG phase changes, same-instance boundary intersections, Fresnel reflection/refraction and subsurface exit points. This is the full path-traced SSS route; the raster preview is not mislabeled as that estimator.

## 4. Physical camera and optical image formation

The HDR pipeline remains scene-linear and HDR until ACES 2. Its optional camera stages are ordered before the final output transform:

- Physical-camera parameters drive depth of field and aperture/anamorphic behavior.
- The HDRPipeline DoF node consumes scene HDR and view depth with focal length, focus distance and f-number-derived blur scale.
- Wavelength-dependent Airy PSF kernels drive chromatic diffraction convolution.
- Lens prescriptions model spherical/aspheric surfaces, wavelength-dependent refractive indices, Fresnel energy and absorption. A ray-traced LUT feeds reciprocal two-surface internal-reflection ghosts into the HDR image.
- The optical flare path combines HDR bloom extraction, lens-flare ghosts and chromatic aberration. These are independent of the ACES 2 output transform.

The optical controls are configurable and can be enabled per HDR pipeline. The GPU depth-of-field and diffraction compute passes remain separately available for workflows requiring explicit GPU texture scheduling. HDRPipeline owns its generated optical textures and disposes them on rebuild/disposal.

## 5. Validation and lifecycle

- CPU layout, reservoir, scene-BVH, SDF, material and optics behavior has deterministic Node coverage.
- WGSL sources are part of the shader-validation/build path.
- GPU resources are explicitly owned and disposed by their passes/pipelines and by Engine.
- Resize recreates size-dependent buffers/textures and invalidates temporal histories.
- Production build, Node tests and Academy CTL ACES 2 parity are required.
- Real-device visual/presentation testing is excluded from this code task.

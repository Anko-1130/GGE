# GGE Physical Rendering Roadmap

This document defines the physical-rendering direction for GGE. It is additive to the current graphics architecture; it does not replace Three.js r187, the existing GGX PBR path, ACES 2, atmosphere LUTs, DDGI, CSM, or the current site/editor shell.

## Design rules

- Prefer physically based transport and energy-conserving estimators over appearance-only effects.
- Keep exact models, controlled approximations, and artistic controls explicitly distinguishable.
- Reuse the existing WebGPU/WGSL, TSL, RenderGraph, temporal-history, depth, motion, and resource-management foundations.
- A feature is not considered integrated merely because a shader, class, or isolated compute pass exists.
- Do not duplicate an existing BRDF, tone mapper, atmosphere environment, or GI contribution.
- GPU capture, sampling, filtering, and shading must share coordinate conventions, exposure/radiance units, depth conventions, and history validity rules.
- Browser/device GPU presentation testing is not part of the code task; shader compilation, CPU tests, and production builds remain required.

## 1. Light transport

### 1.1 ReSTIR family

Implement separate estimators rather than treating ReSTIR as a single universal GI switch:

1. ReSTIR DI for dynamic punctual and area-light direct illumination.
2. ReSTIR GI for indirect illumination using receiver-aware path samples.
3. ReSTIR PT for multi-bounce path samples where path-space reuse is valid.
4. Environment importance sampling with a luminance/solid-angle distribution and MIS against BSDF sampling.
5. A-trous or equivalent edge-aware denoising driven by depth, geometric/shading normals, material identity, roughness, motion and disocclusion.

A reservoir contains the selected sample, weight sum, candidate multiplicity and the target density used for its selection. Reuse must reevaluate the selected sample under the current receiver and account for the source reservoir's target density and multiplicity. Temporal reuse must reject incompatible history; spatial reuse must account for sample correlation and visibility changes. Biased low-noise variants and unbiased estimators are separate quality modes with explicit estimator semantics.

ReSTIR performs importance resampling; it is not itself ray generation, a path tracer, or a denoiser. Initial implementation starts with reusable reservoir math and a generic GPU reservoir-resampling pass. DI/GI/PT candidate generation and shading are subsequent integrations.

### 1.2 Hybrid ray and spatial representations

- Use a WGSL Compute software BVH as the mandatory WebGPU baseline for exact triangle surface identity and material evaluation. The current W3C WebGPU core specification does not expose standard acceleration-structure or ray-query APIs; do not make the renderer depend on vendor-specific or native-only ray-tracing extensions. Add hardware ray queries only as a feature-detected optional backend after browser-standard support exists.
- Use SDFs for signed-distance queries, secondary intersection acceleration, collision/visibility aids and carefully bounded implicit geometry. SDF traversal is an explicit secondary intersection path, not a replacement for the triangle BVH. Small authored analytic SDF sets can use sphere tracing; large fields require a conservative bounds hierarchy, mip/error control and empty-space skipping.
- Use voxel/hashed-grid structures for spatial indexing, medium density, cached radiance and low-frequency transport.
- Do not silently replace mesh visibility with low-resolution SDF/voxel visibility.
- Define conservative bounds, fallback paths, LOD/error bounds and consistent world-space units.
- Preserve multiple importance sampling and the same material BSDF when rays cross representation boundaries.

The objective is not to call an SDF approximation exact path tracing. The renderer must identify which parts are exact triangle/implicit intersections and which are spatial approximations. Since core WebGPU offers programmable compute but no standardized ray-query/acceleration-structure object, the software BVH path is a deliberate first-class renderer subsystem rather than a compatibility fallback.

## 2. Atmosphere and participating media

The existing transmittance, multi-scattering and sky-view LUT path remains the planetary sky/environment model. It is not a camera-space fog renderer.

Add a separate froxel volume system:

- Perspective froxel grid with logarithmic depth slicing and stable viewport/tile mapping.
- Height-, world-position- and volume-texture-driven extinction and scattering coefficients.
- Rayleigh/Mie or Henyey-Greenstein phase evaluation as appropriate to the medium.
- Direct-light injection from sun and clustered local lights.
- Shadow visibility injection from CSM and supported local-light shadow sources.
- Beer-Lambert transmittance and front-to-back radiance integration.
- Temporal reprojection with camera matrices, motion, depth and disocclusion validation.
- Separate controls for fog, dust, smoke and clouds; do not pretend one homogeneous medium models every phenomenon.

Hillaire-style atmosphere methods are production-oriented physical approximations, not exact all-orders path tracing. Froxel volumetrics must not add the planetary sky's scattering a second time. The volume pass represents the camera ray's additional participating media.

## 3. Material and micro-surface model

Retain Three.js r187's existing metallic-roughness/GGX PBR as the base path. Extend through TSL nodes and material extensions rather than installing a second competing BRDF.

Three.js r187 includes `MeshPhysicalNodeMaterial` and `MeshSSSNodeMaterial`. The latter is explicitly experimental and adds a direct-light translucency lobe; it is a useful real-time approximation, not a full BSSRDF, diffusion-profile solution or random-walk path-traced SSS. GGE exposes it as an explicitly labelled optional preview mode. High-fidelity SSS remains a separate transport implementation.

Required layers and models:
- Base dielectric/conductor response with Fresnel and energy conservation.
- Clearcoat as a distinct upper dielectric interface.
- Sheen for fabric/fiber response.
- Anisotropic microfacet distribution and tangent-frame validation.
- Thin-film/iridescence where physically applicable.
- Subsurface scattering using a declared approximation level: r187 experimental direct-translucency preview; diffusion-profile/screen-space for higher-quality real-time; random-walk BSSRDF transport for path-traced modes.
- Transmission, IOR, absorption and thickness with energy and unit consistency.
- POM with conservative bounds, depth-aware self-shadowing, grazing-angle limits and distance/roughness LOD.
- Microdetail layers for normal, roughness, albedo variation, dirt and wear with stable world/material coordinates.

Do not sum independent lobes without accounting for the energy already reflected/transmitted by upper layers. POM changes apparent surface depth but is not real geometry: it cannot provide correct silhouettes, inter-object parallax or general shadow casting. Use displaced/tessellated geometry when those effects matter.

## 4. Physical camera and optical image formation

Add a physical camera model with focal length, sensor dimensions, focus distance, f-number, aperture shape and anamorphic squeeze. The image pipeline must stay scene-linear and HDR until optical integration is complete.

Stages:
1. Geometric camera projection and lens/sensor parameters.
2. Depth of field using a circle-of-confusion model and aperture-shaped point spread.
3. Diffraction derived from aperture and wavelength; use a calibrated PSF or bounded approximation.
4. Lens ghosting/flare using a defined lens-element model or clearly labelled analytic approximation.
5. Optical bloom/glare as PSF convolution, separate from the existing selective artistic bloom.
6. Optional chromatic aberration and vignetting derived from lens/sensor parameters.
7. ACES 2 as the one final display rendering transform.

Anamorphic bokeh is a consequence of aperture/lens geometry and squeeze, not an arbitrary horizontal blur. A physically exact flare requires a lens prescription and wavelength-dependent tracing; a generic screen-space ghost shader is an approximation.

## 5. Integration and completion gates

- ReSTIR output must feed the scene-linear lighting solution before HDR output.
- Froxel scattering must composite before ACES 2 and participate in temporal validity management.
- Material extensions must use the same light transport, BRDF conventions and energy budget as the base PBR path.
- Optical effects must operate in scene-linear HDR and must not duplicate the current bloom or apply a second tone map.
- Resource ownership, resize handling, history invalidation, shader compilation and disposal must be complete.
- Every CPU-side configuration/layout/math path receives deterministic unit tests. WGSL is included in the shader-validation pipeline. Production build and Node tests are required.
- No feature may be labelled production-integrated until its actual render-graph connection and shader execution path exist.

## Current implementation slice

This branch introduces:
- CPU reference reservoir sampling and source-reservoir reuse math.
- A WebGPU reservoir-resampling pass and WGSL kernel. It accepts pre-evaluated candidates; it does not claim to generate DI/GI/PT rays or shade the scene. `Engine.createRestirReservoirPass()` owns its lifetime.
- A WebGPU froxel light-injection pass that evaluates HG phase, directional sun plus directional/point/spot local lights, inverse-square local-light attenuation, caller-supplied sun/local visibility, and per-cell medium coefficients.
- A WebGPU froxel integration pass that accumulates the injected per-cell in-scattering source terms and extinction front-to-back into a 3D radiance/transmittance volume. The final camera-ray sampling/composite stage remains separate.
- Froxel grid/depth mapping, Henyey-Greenstein phase evaluation, Beer-Lambert transmittance and homogeneous participating-media integration helpers. `FroxelVolumePass` performs the GPU front-to-back integration into an RGBA16F 3D volume; its input source term is supplied by a separate lighting-injection stage.
- Physical camera configuration, depth-of-field circle-of-confusion, hyperfocal limits and Airy diffraction-disk calculations.
- A layered `MeshPhysicalNodeMaterial` factory based on Three.js r187's existing BRDF. Optional `MeshSSSNodeMaterial` is explicitly marked as an experimental direct-translucency approximation, not a complete BSSRDF.
- A single optional entry point at `src/graphics/PhysicalRendering.js`.

The software BVH now includes a CPU SAH builder/reference intersector, packed GPU node/triangle layouts, and a WGSL closest-hit traversal pass. `Engine.createSoftwareBVHRayQueryPass()` owns the pass lifetime. This is a per-mesh/local-space triangle query stage, not yet a TLAS scene traversal, material shading or full path tracer.
- Analytic SDF scene support for spheres, rounded boxes, capsules and tori, CPU reference sphere tracing and normal estimation, plus a WGSL sphere-tracing pass. `Engine.createSDFRayMarchPass()` owns its lifetime. The current pass loops over the supplied primitive set per ray step and is intended for small authored implicit-geometry groups until a bounds hierarchy is added.

These are validated foundations, not claims that ReSTIR DI/GI/PT lighting, light candidate generation, froxel light injection/compositing, full BSSRDF transport, full lens flare, aberration simulation or main-view optical post-processing compositing are already active in the main view.

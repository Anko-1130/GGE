# Graphics

- ECS owns entities and simulation systems.
- Three.js `0.187.0` supplies scene, material, and WebGPU renderer primitives.
- WebGPU is mandatory; unsupported devices fail explicitly. WebGL fallback is disabled.
- WGSL is used for custom GPU work; TSL integrates custom nodes with Three.js.
- Render passes declare resource reads/writes; transient resources receive lifetime plans.
- The main view uses Three.js `RenderPipeline`: linear HDR scene rendering, selective HDR bloom composition, then the Academy ACES 2 Output Transform and exactly one target display encoding.
- Bloom uses a per-material MRT intensity mask. Ordinary bright surfaces do not bloom unless a material explicitly opts in. Highlight extraction uses a smooth threshold transition, and the bloom pyramid renders at a configurable fraction of display resolution.
- Bloom must remain before tone mapping; do not apply a second tone-map or sRGB conversion in an HDR effect.
- The renderer is configured with `NoToneMapping` and `LinearSRGBColorSpace`; `HDRPipeline` owns exposure, ACES 2 tone/gamut compression, target peak clamp, and the final sRGB/PQ encoding. Do not enable another Three.js tone mapping or output color transform after this node.
- Atmosphere radiance is generated into a linear `rgba16float` sky-view LUT at 1024x512 with 64 integration steps.
- The atmosphere sky is converted into a PMREM-prefiltered environment map for physically based specular IBL. Its equirectangular radiance is also projected to SH9 for diffuse-GI consumers through `engine.atmosphereDiffuseSH9`.
- SH9 projection uses exact latitudinal texel solid angles and an allocation-free CPU accumulation loop to reduce initialization-time garbage collection.
- The showcase sun uses a 4096² directional shadow map with a tighter orthographic footprint and validated bias/radius controls. The standalone cascade fitter and VSM compute blur remain separate foundations; they are not represented as a fully integrated CSM/VSM runtime.
- Avoid adding arbitrary ambient and hemisphere fill on top of a calibrated environment map; use direct lights and environment irradiance as distinct energy sources.
- Advanced features are not complete until integrated, tested, and visually verified.

## Advanced rendering work in progress

- ACES 2 CPU initialization is implemented in `src/graphics/Color/ACES2Parameters.js` from Academy `init_JMhParams()`, `init_TSParams()`, `make_reach_m_table()`, `make_uniform_hue_gamut_table()`, and `make_upper_hull_gamma_table()`. It generates AP0 input, AP1 Reach, and target limiting-gamut JMh matrices plus the 362-entry padded Reach-M, Cusp, and Upper Hull Gamma tables for Rec.709 SDR 100 nit, P3-D65 HDR 1000 nit, and Rec.2020 HDR 1000 nit. `tools/aces2/compare-academy-ctl.py` builds the official CTL reference probe and compares every JMh matrix element and every table entry against Academy's `ctlrender`; this is a required CI gate. The active `HDRPipeline` routes the post-bloom linear scene through `ACES2OutputNode` and disables Three.js tone mapping/output conversion to avoid a second transform. The final node performs the official ACES 2 order, target peak clamp, and sRGB/PQ display encoding. Hardware/browser presentation testing is intentionally not a required CI gate.
- The current PMREM environment path is already a GGX-prefiltered specular environment path provided by Three.js. It is not yet a GGE-owned importance-sampling pipeline with a separately inspectable BRDF integration LUT, controlled sample budgets, or validated energy-conservation tests. Do not add a second BRDF response on top of Three.js PBR.
- DDGI now has a CPU reference for directional Chebyshev probe visibility and visibility-weighted trilinear SH9 interpolation. The caller must provide mean and mean-square distance moments sampled from the matching probe's directional distance atlas. This is a reference/integration seam, not a GPU DDGI implementation: ray tracing, irradiance/distance atlas updates, probe relocation/classification, temporal blending, and material shader integration remain outstanding.
- Visibility-aware probe sampling combines spatial trilinear weights, probe validity, and directional visibility before normalizing the irradiance coefficients. A missing or fully occluded probe contributes no weight; if every probe is rejected, sampling returns null and irradiance evaluates to black.

## Color, IBL and DDGI reference layer

The following CPU-side reference algorithms are implemented and tested, but are not yet wired as a complete frame-rendering path:

- **Color:** The live ACES 2 path uses the official JMh-based tone scale, chroma compression, hue-dependent gamut compression, target peak clamp, and sRGB/PQ display encoding. The three target presets use matching limiting/encoding primaries, so the Academy optional `scale_white` step is disabled. CPU matrix/table parity is checked against official CTL in CI; GPU device/image regression remains outside the current validation gate.
- **IBL:** Heitz-style GGX visible-normal sampling, a CPU split-sum BRDF integration reference, and a multiple-scattering compensation reference. These functions are not yet a GPU LUT baker or material shader integration. The production PMREM path remains Three.js-managed; do not double-apply the BRDF response.
- **DDGI:** Probe classification, bounded relocation, temporal hysteresis blending, ordered update-stage planning, and the previously added visibility-weighted SH9 interpolation. These provide deterministic CPU references. Directional distance capture, GPU irradiance/distance atlas updates, compute classification/relocation, GPU temporal blending, and runtime material integration are not yet complete.

### Required completion gates

1. **ACES 2:** keep the Academy CTL numerical parity test green for all JMh matrices and generated tables on Rec.709, P3, and Rec.2020. Add browser/WebGPU image regression and HDR-surface presentation validation when target hardware testing is scheduled.
2. **IBL:** bake GPU GGX VNDF-prefiltered environment mips and the split-sum BRDF LUT; integrate the LUT exactly once in the PBR specular path; add white-furnace energy tests across roughness, view angle, metallic and dielectric Fresnel, including multiple-scattering compensation.
3. **DDGI:** create/update directional distance observations on GPU; allocate irradiance and distance-moment atlases; run classification, relocation, SH irradiance integration, distance moment integration and temporal hysteresis; expose the resulting probe data to the runtime material shader; test leak suppression and temporal stability in a deterministic scene.

A successful unit test or production build is not a substitute for GPU shader compilation, browser WebGPU execution, image-based regression, or target-GPU profiling.

## GPU kernel implementation layer (in progress)

The following WGSL kernels are now present on the feature branch:

- `src/graphics/IBL/GGXPrefilter.wgsl`: compute prefilter for the six cube faces using GGX importance sampling and cosine-weighted radiance accumulation. Dispatch once per roughness level and write each level to its own atlas/mip allocation.
- `src/graphics/IBL/BRDFLUT.wgsl`: split-sum A/B integration kernel using Hammersley sampling and Smith-GGX visibility.
- `src/graphics/GI/DDGIDistanceCapture.wgsl`: fragment stage that writes normalized probe-to-surface distance for a cubemap face capture.
- `src/graphics/GI/DDGIUpdate.wgsl`: compute stage that integrates directional radiance into SH9, accumulates first/second distance moments, classifies probes, applies bounded relocation, and blends temporal history.

These are shader kernels, not yet a connected runtime pipeline. The host-side WebGPU work still must allocate compatible cube-face/mip and probe atlas resources, create bind groups and pipelines, dispatch in dependency order, handle barriers/resource transitions, and publish the resulting textures/buffers to PBR materials. The DDGI radiance observation buffer must be populated by a matching radiance capture pass; the distance-only fragment stage does not generate radiance. The SH integration currently assumes approximately uniform-sphere ray directions; cubemap capture requires solid-angle weighting or an equivalent sampling correction before production use.

**ACES 2 status:** `src/graphics/Color/ACES2OutputTransform.wgsl` now contains the Academy JMh conversion, Michaelis-Menten tone scale, hue-preserving chroma compression, reach/limiting-gamut compression, calibrated-display white limiting, and sRGB/PQ display encoding stages. The shader consumes target-specific JMh matrices, a uniform 360-sample reach-M table, and a hue-sorted 360-sample cusp/upper-hull table through its uniform/storage interface. The complete Academy initialization algorithm that derives the AP0/reach/limiting-gamut JMh matrices, reach-M table, hue-sorted cusp table, and upper-hull gamma table—and the host-side Rec.709/P3/Rec.2020 parameter builder—are **not yet implemented**, so the shader is not yet runnable as a complete ACES 2 output path. The WGSL now includes AP1-to-AP0 input conversion for the engine's ACEScg working space, the official tone-scale/chroma/gamut equations, the target-display matrix, peak clamp, optional calibrated-white scale, and sRGB/PQ encoding. It must not be enabled in the renderer until those buffers are generated for Rec.709 SDR, P3 HDR, and Rec.2020 HDR and its output is compared to the Academy CTL reference. The WGSL implementation is derived from Apache-2.0 ACES Core; preserve the upstream license notice.

### GPU validation gates

- Compile every WGSL module with the target WebGPU implementation and validate bind-group/resource formats.
- Compare the ACES 2 shader output against Academy reference output for Rec.709 SDR, P3 HDR, and Rec.2020 HDR across neutral ramps, hue sweeps, negative/AP1-out-of-gamut samples, and highlight ramps.
- Run white-furnace tests over roughness, NdotV, metallic and dielectric Fresnel; check energy conservation and multiple-scattering compensation.
- Run DDGI leak tests with walls/corners and occluded probes; check relocation bounds and temporal stability over repeated captures.

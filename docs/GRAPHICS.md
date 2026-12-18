# Graphics

- ECS owns entities and simulation systems.
- Three.js `0.187.0` supplies scene, material, and WebGPU renderer primitives.
- WebGPU is mandatory; unsupported devices fail explicitly. WebGL fallback is disabled.
- WGSL is used for custom GPU work; TSL integrates custom nodes with Three.js.
- Render passes declare resource reads/writes; transient resources receive lifetime plans.
- The main view uses Three.js `RenderPipeline`: linear HDR scene rendering, selective HDR bloom composition, then one ACES filmic tone-map and sRGB output transform.
- Bloom uses a per-material MRT intensity mask. Ordinary bright surfaces do not bloom unless a material explicitly opts in. Highlight extraction uses a smooth threshold transition, and the bloom pyramid renders at a configurable fraction of display resolution.
- Bloom must remain before tone mapping; do not apply a second tone-map or sRGB conversion in an HDR effect.
- The renderer uses `ACESFilmicToneMapping` with configurable exposure and an sRGB display output. This is Three.js's ACES filmic approximation, not a claim of a complete Academy ACES RRT/ODT implementation.
- Atmosphere radiance is generated into a linear `rgba16float` sky-view LUT at 1024x512 with 64 integration steps.
- The atmosphere sky is converted into a PMREM-prefiltered environment map for physically based specular IBL. Its equirectangular radiance is also projected to SH9 for diffuse-GI consumers through `engine.atmosphereDiffuseSH9`.
- SH9 projection uses exact latitudinal texel solid angles and an allocation-free CPU accumulation loop to reduce initialization-time garbage collection.
- The showcase sun uses a 4096² directional shadow map with a tighter orthographic footprint and validated bias/radius controls. The standalone cascade fitter and VSM compute blur remain separate foundations; they are not represented as a fully integrated CSM/VSM runtime.
- Avoid adding arbitrary ambient and hemisphere fill on top of a calibrated environment map; use direct lights and environment irradiance as distinct energy sources.
- Advanced features are not complete until integrated, tested, and visually verified.

## Advanced rendering work in progress

- ACES 2 is a distinct rendering-transform and gamut-mapping system. The current renderer still uses Three.js ACESFilmicToneMapping; it must not be relabeled as ACES 2. A real ACES 2 path needs an explicitly selected working gamut, display target, chromatic adaptation, rendering transform, gamut compression, and a single output encoding stage.
- The current PMREM environment path is already a GGX-prefiltered specular environment path provided by Three.js. It is not yet a GGE-owned importance-sampling pipeline with a separately inspectable BRDF integration LUT, controlled sample budgets, or validated energy-conservation tests. Do not add a second BRDF response on top of Three.js PBR.
- DDGI now has a CPU reference for directional Chebyshev probe visibility and visibility-weighted trilinear SH9 interpolation. The caller must provide mean and mean-square distance moments sampled from the matching probe's directional distance atlas. This is a reference/integration seam, not a GPU DDGI implementation: ray tracing, irradiance/distance atlas updates, probe relocation/classification, temporal blending, and material shader integration remain outstanding.
- Visibility-aware probe sampling combines spatial trilinear weights, probe validity, and directional visibility before normalizing the irradiance coefficients. A missing or fully occluded probe contributes no weight; if every probe is rejected, sampling returns null and irradiance evaluates to black.

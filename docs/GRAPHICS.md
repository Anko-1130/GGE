# Graphics

- ECS owns entities and simulation systems.
- Three.js `0.187.0` supplies scene, material, and WebGPU renderer primitives.
- WebGPU is mandatory; unsupported devices fail explicitly. WebGL fallback is disabled.
- WGSL is used for custom GPU work; TSL integrates custom nodes with Three.js.
- Render passes declare resource reads/writes; transient resources receive lifetime plans.
- The main view uses Three.js `RenderPipeline`: linear HDR scene rendering, selective HDR bloom composition, then the Academy ACES 2 Output Transform and one target BT.1886/PQ display encoding.
- Bloom uses a per-material MRT intensity mask. Ordinary bright surfaces do not bloom unless a material explicitly opts in. Highlight extraction uses a scene-linear soft-knee threshold, avoiding a hard halo boundary. Bloom contributes RGB radiance only; scene alpha is preserved.
- The renderer uses `NoToneMapping` and `LinearSRGBColorSpace`; `HDRPipeline` owns exposure, ACES 2 tone/chroma/gamut compression, target peak clamp, and final BT.1886/PQ encoding. `Engine` accepts `hdrOptions`, and `setHDRPipelineOptions()` / `setHDRExposure()` update the active output path. Pipeline replacement disposes the old owner before activating the new one so stale renderer state cannot overwrite ACES 2 settings. Do not add another tone map or transfer conversion after this stage.
- Environment radiance remains linear through PMREM preprocessing. A single scene-level environment multiplier controls IBL energy; per-material `envMapIntensity` stays at 1 unless a deliberate material-specific override is required.
- Atmosphere radiance is generated into a linear `rgba16float` sky-view LUT at 1024x512 with 64 integration steps. Sky-view integration samples the transmittance LUT with explicit-LOD bilinear filtering to avoid nearest-texel angular and altitude banding.
- The atmosphere sky is converted into a PMREM-prefiltered environment map for physically based specular IBL. Its equirectangular radiance is also projected to SH9 for diffuse-GI consumers through `engine.atmosphereDiffuseSH9`.
- SH9 projection uses exact latitudinal texel solid angles and an allocation-free CPU accumulation loop to reduce initialization-time garbage collection.
- The showcase sun now uses Three.js WebGPU-native `CSMShadowNode` with four practical cascades, overlap fading, and a configurable maximum shadow distance. The active camera is assigned to CSM and cascade frustums are refreshed when the sun direction changes. The independent cascade fitter remains a CPU reference for regression tests; VSM blur is not yet part of this CSM path.
- Avoid adding arbitrary ambient and hemisphere fill on top of a calibrated environment map; use direct lights and environment irradiance as distinct energy sources.
- Advanced features are not complete until integrated, tested, and visually verified.

## Academy ACES 2 Output Transform

- CPU initialization in `src/graphics/Color/ACES2Parameters.js` generates AP0 input, AP1 Reach, and target limiting-gamut JMh matrices together with the Reach-M, hue-sorted Cusp, and Upper Hull Gamma tables.
- Target presets: Rec.709 SDR 100 nit, P3-D65 HDR 1000 nit, and Rec.2020 HDR 1000 nit.
- `HDRPipeline` applies exposure and bloom in linear HDR, then passes its output through `ACES2OutputNode`. Three.js tone mapping and output color conversion are disabled so ACES 2 is applied exactly once.
- The output node follows Academy's order: AP0 clamp through AP1, JMh conversion, tonescale/chroma compression, limiting-gamut compression, limiting RGB conversion, target peak clamp, then BT.1886 or ST 2084 PQ display encoding.
- Optional Academy white scaling is disabled for these presets because their limiting and display primaries are identical.
- `tests/fixtures/aces2-academy-reference.ctl` and `tools/aces2/compare-academy-ctl.py` compare CPU matrices and all 362 padded values in Reach-M, Cusp, and Upper Hull Gamma for all three targets against official Academy CTL. This comparison is a CI gate.
- Browser/device image validation and HDR presentation surface validation are intentionally not included in this task.

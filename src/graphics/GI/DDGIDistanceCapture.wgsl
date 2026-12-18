// DDGI distance capture fragment stage.
// Render this once per probe and cubemap face into a linear R32Float target.
// The host supplies the probe origin and renders the scene from the corresponding face view.
struct CaptureParams {
  probeOrigin: vec3<f32>,
  maxDistance: f32,
};
@group(0) @binding(0) var<uniform> capture: CaptureParams;
struct FragmentInput {
  @location(0) worldPosition: vec3<f32>,
};
@fragment
fn captureProbeDistance(input: FragmentInput) -> @location(0) f32 {
  let distance = length(input.worldPosition - capture.probeOrigin);
  return clamp(distance / max(capture.maxDistance, 1e-5), 0.0, 1.0);
}

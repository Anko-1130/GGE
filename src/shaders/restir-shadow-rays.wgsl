struct Surface {
  positionValid: vec4<f32>,
  normalRoughness: vec4<f32>,
  albedoMetalness: vec4<f32>,
  viewDirectionPadding: vec4<f32>,
};
struct Light {
  positionKind: vec4<f32>,
  directionRange: vec4<f32>,
  radianceIntensity: vec4<f32>,
  conePadding: vec4<f32>,
};
struct Reservoir {
  sampleId: u32,
  sampleCount: u32,
  weightSum: f32,
  targetPdf: f32,
};
struct Ray {
  originTMin: vec4<f32>,
  directionTMax: vec4<f32>,
};
struct Parameters {
  pixelCount: u32,
  lightCount: u32,
  rayBias: f32,
  padding: u32,
};
@group(0) @binding(0) var<storage, read> surfaces: array<Surface>;
@group(0) @binding(1) var<storage, read> lights: array<Light>;
@group(0) @binding(2) var<storage, read> reservoirs: array<Reservoir>;
@group(0) @binding(3) var<storage, read_write> rays: array<Ray>;
@group(0) @binding(4) var<uniform> parameters: Parameters;
const INVALID_SAMPLE: u32 = 0xffffffffu;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let pixel = invocation.x;
  if (pixel >= parameters.pixelCount) { return; }
  let surface = surfaces[pixel];
  let reservoir = reservoirs[pixel];
  var ray = Ray(vec4<f32>(surface.positionValid.xyz, 0.0), vec4<f32>(0.0, 0.0, 1.0, 0.0));
  if (surface.positionValid.w > 0.0 && reservoir.sampleCount > 0u &&
      reservoir.sampleId < parameters.lightCount && reservoir.weightSum > 0.0) {
    let light = lights[reservoir.sampleId];
    let kind = u32(light.positionKind.w);
    var direction = normalize(-light.directionRange.xyz);
    var maxDistance = 1e30;
    if (kind != 0u) {
      let delta = light.positionKind.xyz - surface.positionValid.xyz;
      let distance = length(delta);
      direction = delta / max(distance, 1e-6);
      maxDistance = max(distance - parameters.rayBias * 2.0, parameters.rayBias);
    }
    let normal = normalize(surface.normalRoughness.xyz);
    let side = select(-1.0, 1.0, dot(normal, direction) >= 0.0);
    let origin = surface.positionValid.xyz + normal * (parameters.rayBias * side);
    ray = Ray(vec4<f32>(origin, parameters.rayBias), vec4<f32>(direction, maxDistance));
  }
  rays[pixel] = ray;
}

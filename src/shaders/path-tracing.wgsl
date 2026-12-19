struct BVHNode {
  boundsMin: vec3<f32>,
  leftChild: u32,
  boundsMax: vec3<f32>,
  rightChild: u32,
  firstTriangle: u32,
  triangleCount: u32,
  padding0: u32,
  padding1: u32,
};

struct BVHTriangle {
  v0: vec3<f32>,
  padding0: f32,
  v1: vec3<f32>,
  padding1: f32,
  v2: vec3<f32>,
  padding2: f32,
  originalTriangleIndex: u32,
  materialId: u32,
  padding3: u32,
  padding4: u32,
};

struct Instance {
  worldToLocal: mat4x4<f32>,
  localToWorld: mat4x4<f32>,
  nodeBase: u32,
  nodeCount: u32,
  materialBase: u32,
  instanceId: u32,
};

struct Ray {
  origin: vec3<f32>,
  tMin: f32,
  direction: vec3<f32>,
  tMax: f32,
};

struct Hit {
  distance: f32,
  triangleIndex: u32,
  materialId: u32,
  instanceIndex: u32,
  barycentrics: vec2<f32>,
  status: u32,
  padding0: u32,
  position: vec3<f32>,
  padding1: f32,
  normal: vec3<f32>,
  padding2: f32,
  shadingNormal: vec3<f32>,
  padding3: f32,
  uv: vec2<f32>,
  padding4: vec2<f32>,
};

struct Material {
  baseColorRoughness: vec4<f32>,
  emissionMetalness: vec4<f32>,
  sigmaAAndIOR: vec4<f32>,
  sigmaSAndG: vec4<f32>,
  subsurfaceParameters: vec4<f32>,
  textureLayers: vec4<u32>,
};

struct Light {
  positionKind: vec4<f32>,
  directionRange: vec4<f32>,
  radianceIntensity: vec4<f32>,
  conePadding: vec4<f32>,
};

struct Parameters {
  rayCount: u32,
  tlasNodeCount: u32,
  blasNodeCount: u32,
  triangleCount: u32,
  instanceCount: u32,
  instanceIndexCount: u32,
  materialCount: u32,
  lightCount: u32,
  maxBounces: u32,
  maxSSSSteps: u32,
  frameIndex: u32,
  maxStackSize: u32,
  environmentRadiance: vec4<f32>,
};

struct BRDFSample {
  direction: vec3<f32>,
  pdf: f32,
};

struct LightSample {
  direction: vec3<f32>,
  radiance: vec3<f32>,
  maxDistance: f32,
  valid: u32,
};

struct SSSResult {
  position: vec3<f32>,
  normal: vec3<f32>,
  direction: vec3<f32>,
  throughput: vec3<f32>,
  success: u32,
};

@group(0) @binding(0) var<storage, read> tlasNodes: array<BVHNode>;
@group(0) @binding(1) var<storage, read> blasNodes: array<BVHNode>;
@group(0) @binding(2) var<storage, read> triangles: array<BVHTriangle>;
@group(0) @binding(3) var<storage, read> triangleAttributes: array<vec4<f32>>;
@group(0) @binding(4) var<storage, read> instances: array<Instance>;
@group(0) @binding(5) var<storage, read> instanceIndices: array<u32>;
@group(0) @binding(6) var<storage, read> materials: array<Material>;
@group(0) @binding(7) var<storage, read> lights: array<Light>;
@group(0) @binding(8) var<storage, read> primaryRays: array<Ray>;
@group(0) @binding(9) var<storage, read_write> outputRadiance: array<vec4<f32>>;
@group(0) @binding(10) var<uniform> parameters: Parameters;
@group(0) @binding(11) var materialTextures: texture_2d_array<f32>;
@group(0) @binding(12) var materialTextureSampler: sampler;

const INVALID_INDEX: u32 = 0xffffffffu;
const PI: f32 = 3.141592653589793;
const TWO_PI: f32 = 6.283185307179586;
const EPSILON: f32 = 1e-7;
const RAY_BIAS: f32 = 0.0005;

fn hash32(input: u32) -> u32 {
  var value = input;
  value ^= value >> 16u;
  value *= 0x7feb352du;
  value ^= value >> 15u;
  value *= 0x846ca68bu;
  value ^= value >> 16u;
  return value;
}

fn random01(state: ptr<function, u32>) -> f32 {
  *state = hash32(*state + 0x9e3779b9u);
  return f32(*state >> 8u) * (1.0 / 16777216.0);
}

fn intersectBounds(ray: Ray, node: BVHNode, closestDistance: f32) -> bool {
  var nearDistance = ray.tMin;
  var farDistance = min(ray.tMax, closestDistance);
  for (var axis = 0u; axis < 3u; axis += 1u) {
    let origin = ray.origin[axis];
    let direction = ray.direction[axis];
    let minimum = node.boundsMin[axis];
    let maximum = node.boundsMax[axis];
    if (abs(direction) <= 1e-20) {
      if (origin < minimum || origin > maximum) return false;
    } else {
      let inverseDirection = 1.0 / direction;
      var first = (minimum - origin) * inverseDirection;
      var second = (maximum - origin) * inverseDirection;
      if (first > second) {
        let temporary = first;
        first = second;
        second = temporary;
      }
      nearDistance = max(nearDistance, first);
      farDistance = min(farDistance, second);
      if (farDistance < nearDistance) return false;
    }
  }
  return farDistance >= ray.tMin && nearDistance <= closestDistance;
}

fn intersectTriangle(ray: Ray, triangle: BVHTriangle, closestDistance: f32) -> vec3<f32> {
  let edge1 = triangle.v1 - triangle.v0;
  let edge2 = triangle.v2 - triangle.v0;
  let p = cross(ray.direction, edge2);
  let determinant = dot(edge1, p);
  if (abs(determinant) <= EPSILON) return vec3<f32>(-1.0, 0.0, 0.0);
  let inverseDeterminant = 1.0 / determinant;
  let offset = ray.origin - triangle.v0;
  let u = dot(offset, p) * inverseDeterminant;
  if (u < 0.0 || u > 1.0) return vec3<f32>(-1.0, 0.0, 0.0);
  let q = cross(offset, edge1);
  let v = dot(ray.direction, q) * inverseDeterminant;
  if (v < 0.0 || u + v > 1.0) return vec3<f32>(-1.0, 0.0, 0.0);
  let distance = dot(edge2, q) * inverseDeterminant;
  if (distance < ray.tMin || distance > closestDistance || distance > ray.tMax) {
    return vec3<f32>(-1.0, 0.0, 0.0);
  }
  return vec3<f32>(distance, u, v);
}

fn transformNormal(worldToLocal: mat4x4<f32>, normal: vec3<f32>) -> vec3<f32> {
  return normalize((transpose(worldToLocal) * vec4<f32>(normal, 0.0)).xyz);
}

fn loadShadingNormal(triangleIndex: u32, barycentrics: vec2<f32>,
                     triangle: BVHTriangle, worldToLocal: mat4x4<f32>) -> vec3<f32> {
  let a0 = triangleAttributes[triangleIndex * 4u];
  let a1 = triangleAttributes[triangleIndex * 4u + 1u];
  let a2 = triangleAttributes[triangleIndex * 4u + 2u];
  let a3 = triangleAttributes[triangleIndex * 4u + 3u];
  let flags = bitcast<u32>(a3.w);
  let weights = vec3<f32>(1.0 - barycentrics.x - barycentrics.y,
    barycentrics.x, barycentrics.y);
  var localNormal = normalize(cross(triangle.v1 - triangle.v0, triangle.v2 - triangle.v0));
  if ((flags & 1u) != 0u) {
    let n0 = a0.xyz;
    let n1 = vec3<f32>(a0.w, a1.x, a1.y);
    let n2 = vec3<f32>(a1.z, a1.w, a2.x);
    localNormal = normalize(n0 * weights.x + n1 * weights.y + n2 * weights.z);
  }
  return transformNormal(worldToLocal, localNormal);
}

fn loadUV(triangleIndex: u32, barycentrics: vec2<f32>) -> vec2<f32> {
  let a2 = triangleAttributes[triangleIndex * 4u + 2u];
  let a3 = triangleAttributes[triangleIndex * 4u + 3u];
  let weights = vec3<f32>(1.0 - barycentrics.x - barycentrics.y,
    barycentrics.x, barycentrics.y);
  return a2.yz * weights.x + vec2<f32>(a2.w, a3.x) * weights.y + a3.yz * weights.z;
}

fn traceScene(worldRay: Ray, requiredInstance: u32) -> Hit {
  var result = Hit(worldRay.tMax, INVALID_INDEX, 0u, INVALID_INDEX,
    vec2<f32>(0.0), 0u, 0u, vec3<f32>(0.0), 0.0,
    vec3<f32>(0.0), 0.0, vec3<f32>(0.0), 0.0,
    vec2<f32>(0.0), vec2<f32>(0.0));
  if (length(worldRay.direction) <= EPSILON) return result;

  var tlasStack: array<u32, 64>;
  var tlasStackSize = 1u;
  tlasStack[0] = 0u;
  while (tlasStackSize > 0u) {
    tlasStackSize -= 1u;
    let tlasIndex = tlasStack[tlasStackSize];
    if (tlasIndex >= parameters.tlasNodeCount) continue;
    let tlasNode = tlasNodes[tlasIndex];
    if (!intersectBounds(worldRay, tlasNode, result.distance)) continue;
    if (tlasNode.triangleCount > 0u) {
      for (var instanceOffset = 0u; instanceOffset < tlasNode.triangleCount; instanceOffset += 1u) {
        let indexOffset = tlasNode.firstTriangle + instanceOffset;
        if (indexOffset >= parameters.instanceIndexCount) continue;
        let instanceIndex = instanceIndices[indexOffset];
        if (instanceIndex >= parameters.instanceCount) continue;
        let instance = instances[instanceIndex];
        if (requiredInstance != INVALID_INDEX && instance.instanceId != requiredInstance) continue;
        let localRay = Ray(
          (instance.worldToLocal * vec4<f32>(worldRay.origin, 1.0)).xyz,
          worldRay.tMin,
          (instance.worldToLocal * vec4<f32>(worldRay.direction, 0.0)).xyz,
          result.distance
        );
        var blasStack: array<u32, 64>;
        var blasStackSize = 1u;
        blasStack[0] = instance.nodeBase;
        while (blasStackSize > 0u) {
          blasStackSize -= 1u;
          let blasIndex = blasStack[blasStackSize];
          if (blasIndex >= parameters.blasNodeCount) continue;
          let blasNode = blasNodes[blasIndex];
          if (!intersectBounds(localRay, blasNode, result.distance)) continue;
          if (blasNode.triangleCount > 0u) {
            for (var triangleOffset = 0u; triangleOffset < blasNode.triangleCount; triangleOffset += 1u) {
              let triangleIndex = blasNode.firstTriangle + triangleOffset;
              if (triangleIndex >= parameters.triangleCount) continue;
              let triangle = triangles[triangleIndex];
              let candidate = intersectTriangle(localRay, triangle, result.distance);
              if (candidate.x < 0.0) continue;
              let geometricLocal = normalize(cross(triangle.v1 - triangle.v0, triangle.v2 - triangle.v0));
              let geometricWorld = transformNormal(instance.worldToLocal, geometricLocal);
              result = Hit(
                candidate.x, triangle.originalTriangleIndex,
                instance.materialBase + triangle.materialId, instance.instanceId,
                candidate.yz, 1u, 0u,
                worldRay.origin + worldRay.direction * candidate.x, 0.0,
                geometricWorld, 0.0,
                loadShadingNormal(triangleIndex, candidate.yz, triangle, instance.worldToLocal), 0.0,
                loadUV(triangleIndex, candidate.yz), vec2<f32>(0.0)
              );
            }
          } else if (blasStackSize + 2u <= 64u) {
            blasStack[blasStackSize] = blasNode.leftChild;
            blasStack[blasStackSize + 1u] = blasNode.rightChild;
            blasStackSize += 2u;
          }
        }
      }
    } else if (tlasStackSize + 2u <= 64u) {
      tlasStack[tlasStackSize] = tlasNode.leftChild;
      tlasStack[tlasStackSize + 1u] = tlasNode.rightChild;
      tlasStackSize += 2u;
    }
  }
  return result;
}

fn makeBasis(normal: vec3<f32>) -> mat3x3<f32> {
  let helper = select(vec3<f32>(0.0, 0.0, 1.0),
    vec3<f32>(0.0, 1.0, 0.0), abs(normal.z) > 0.999);
  let tangent = normalize(cross(helper, normal));
  let bitangent = cross(normal, tangent);
  return mat3x3<f32>(tangent, bitangent, normal);
}

fn sampleCosineHemisphere(normal: vec3<f32>, rng: ptr<function, u32>) -> vec3<f32> {
  let r1 = random01(rng);
  let r2 = random01(rng);
  let radius = sqrt(r1);
  let phi = TWO_PI * r2;
  let local = vec3<f32>(radius * cos(phi), radius * sin(phi), sqrt(max(1.0 - r1, 0.0)));
  return normalize(makeBasis(normal) * local);
}

fn sampleHenyeyGreenstein(forward: vec3<f32>, anisotropy: f32,
                          rng: ptr<function, u32>) -> vec3<f32> {
  let u = random01(rng);
  let v = random01(rng);
  let g = clamp(anisotropy, -0.95, 0.95);
  var cosTheta = 1.0 - 2.0 * u;
  if (abs(g) > 1e-3) {
    let ratio = (1.0 - g * g) / (1.0 - g + 2.0 * g * u);
    cosTheta = clamp((1.0 + g * g - ratio * ratio) / (2.0 * g), -1.0, 1.0);
  }
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let phi = TWO_PI * v;
  let local = vec3<f32>(sinTheta * cos(phi), sinTheta * sin(phi), cosTheta);
  return normalize(makeBasis(normalize(forward)) * local);
}

fn sampleGGX(normal: vec3<f32>, roughness: f32,
             rng: ptr<function, u32>) -> vec3<f32> {
  let alpha = max(roughness * roughness, 0.001);
  let alphaSquared = alpha * alpha;
  let r1 = random01(rng);
  let r2 = random01(rng);
  let phi = TWO_PI * r1;
  let cosTheta = sqrt((1.0 - r2) / max(1.0 + (alphaSquared - 1.0) * r2, 1e-6));
  let sinTheta = sqrt(max(1.0 - cosTheta * cosTheta, 0.0));
  let halfVector = makeBasis(normal) *
    vec3<f32>(sinTheta * cos(phi), sinTheta * sin(phi), cosTheta);
  return normalize(halfVector);
}

fn ggxDistribution(noH: f32, roughness: f32) -> f32 {
  let alpha = max(roughness * roughness, 0.001);
  let alphaSquared = alpha * alpha;
  let denominator = noH * noH * (alphaSquared - 1.0) + 1.0;
  return alphaSquared / max(PI * denominator * denominator, 1e-8);
}

fn smithG1(noX: f32, roughness: f32) -> f32 {
  let alphaSquared = max(roughness * roughness * roughness * roughness, 1e-6);
  return 2.0 * noX / max(noX + sqrt(alphaSquared + (1.0 - alphaSquared) * noX * noX), 1e-8);
}

fn fresnelSchlick(f0: vec3<f32>, voH: f32) -> vec3<f32> {
  return f0 + (vec3<f32>(1.0) - f0) * pow(1.0 - clamp(voH, 0.0, 1.0), 5.0);
}

fn evaluateBRDF(material: Material, normal: vec3<f32>,
                 viewDirection: vec3<f32>, lightDirection: vec3<f32>) -> vec4<f32> {
  let noV = max(dot(normal, viewDirection), 0.0);
  let noL = max(dot(normal, lightDirection), 0.0);
  if (noV <= 0.0 || noL <= 0.0) return vec4<f32>(0.0);
  let halfVector = normalize(viewDirection + lightDirection);
  let noH = max(dot(normal, halfVector), 0.0);
  let voH = max(dot(viewDirection, halfVector), 0.0);
  let roughness = clamp(material.baseColorRoughness.w, 0.02, 1.0);
  let metalness = clamp(material.emissionMetalness.w, 0.0, 1.0);
  let albedo = material.baseColorRoughness.rgb;
  let f0 = mix(vec3<f32>(0.04), albedo, metalness);
  let fresnel = fresnelSchlick(f0, voH);
  let distribution = ggxDistribution(noH, roughness);
  let geometry = smithG1(noV, roughness) * smithG1(noL, roughness);
  let specular = fresnel * distribution * geometry /
    max(4.0 * noV * noL, 1e-7);
  let diffuse = albedo * ((1.0 - metalness) / PI) * (vec3<f32>(1.0) - fresnel);
  let specularProbability = clamp(0.25 + 0.5 * metalness, 0.05, 0.95);
  let diffusePdf = noL / PI;
  let specularPdf = distribution * noH / max(4.0 * voH, 1e-7);
  let pdf = mix(diffusePdf, specularPdf, specularProbability);
  return vec4<f32>(diffuse + specular, pdf);
}

fn sampleBRDF(material: Material, normal: vec3<f32>, viewDirection: vec3<f32>,
              rng: ptr<function, u32>) -> BRDFSample {
  let specularProbability = clamp(0.25 + 0.5 * material.emissionMetalness.w, 0.05, 0.95);
  var direction = sampleCosineHemisphere(normal, rng);
  if (random01(rng) < specularProbability) {
    let halfVector = sampleGGX(normal, material.baseColorRoughness.w, rng);
    direction = reflect(-viewDirection, halfVector);
    if (dot(direction, normal) <= 0.0) {
      direction = sampleCosineHemisphere(normal, rng);
    }
  }
  let evaluated = evaluateBRDF(material, normal, viewDirection, direction);
  return BRDFSample(direction, evaluated.w);
}

fn sampleDirectLight(point: vec3<f32>, light: Light) -> LightSample {
  let kind = u32(light.positionKind.w);
  var direction = vec3<f32>(0.0);
  var radiance = light.radianceIntensity.rgb * light.radianceIntensity.w;
  var maxDistance = 1e30;
  if (kind == 0u) {
    direction = normalize(-light.directionRange.xyz);
  } else {
    let delta = light.positionKind.xyz - point;
    let distanceSquared = dot(delta, delta);
    let distance = sqrt(distanceSquared);
    if (distance <= RAY_BIAS || distance > light.directionRange.w) {
      return LightSample(vec3<f32>(0.0), vec3<f32>(0.0), 0.0, 0u);
    }
    direction = delta / distance;
    maxDistance = distance - RAY_BIAS * 2.0;
    radiance /= max(distanceSquared, 1e-5);
    if (kind == 2u) {
      let cone = dot(normalize(light.directionRange.xyz), -direction);
      radiance *= smoothstep(light.conePadding.x, light.conePadding.y, cone);
    }
  }
  return LightSample(direction, radiance, maxDistance, 1u);
}


fn evaluateMaterialTextures(source: Material, uv: vec2<f32>) -> Material {
  var material = source;
  if (source.textureLayers.x != INVALID_INDEX) {
    let baseColor = textureSampleLevel(
      materialTextures, materialTextureSampler, uv,
      i32(source.textureLayers.x), 0.0
    );
    material.baseColorRoughness = vec4(
      source.baseColorRoughness.rgb * baseColor.rgb,
      source.baseColorRoughness.w
    );
  }
  if (source.textureLayers.y != INVALID_INDEX) {
    let emission = textureSampleLevel(
      materialTextures, materialTextureSampler, uv,
      i32(source.textureLayers.y), 0.0
    );
    material.emissionMetalness = vec4(
      source.emissionMetalness.rgb * emission.rgb,
      source.emissionMetalness.w
    );
  }
  if (source.textureLayers.z != INVALID_INDEX) {
    let metalRoughness = textureSampleLevel(
      materialTextures, materialTextureSampler, uv,
      i32(source.textureLayers.z), 0.0
    );
    material.emissionMetalness.w =
      clamp(source.emissionMetalness.w * metalRoughness.r, 0.0, 1.0);
    material.baseColorRoughness.w =
      clamp(source.baseColorRoughness.w * metalRoughness.g, 0.02, 1.0);
  }
  return material;
}

fn fresnelDielectric(cosIncident: f32, ior: f32) -> f32 {
  let f0 = (ior - 1.0) / (ior + 1.0);
  let f02 = f0 * f0;
  return f02 + (1.0 - f02) * pow(1.0 - clamp(cosIncident, 0.0, 1.0), 5.0);
}

fn randomWalkSubsurface(entry: Hit, entryRay: Ray, material: Material,
                        rng: ptr<function, u32>) -> SSSResult {
  let sigmaA = max(material.sigmaAAndIOR.rgb, vec3<f32>(0.0));
  let sigmaS = max(material.sigmaSAndG.rgb, vec3<f32>(0.0));
  let sigmaT = sigmaA + sigmaS;
  let meanSigmaT = (sigmaT.r + sigmaT.g + sigmaT.b) / 3.0;
  if (meanSigmaT <= 1e-6 || max(sigmaS.r, max(sigmaS.g, sigmaS.b)) <= 1e-6 ||
      entry.instanceIndex == INVALID_INDEX) {
    return SSSResult(entry.position, entry.normal, entryRay.direction, vec3<f32>(0.0), 0u);
  }

  var throughput = vec3<f32>(1.0);
  let entryNormal = select(entry.normal, -entry.normal,
    dot(entryRay.direction, entry.normal) > 0.0);
  var origin = entry.position - entryNormal * RAY_BIAS;
  var direction = sampleCosineHemisphere(-entryNormal, rng);

  for (var step = 0u; step < parameters.maxSSSSteps; step += 1u) {
    let freeDistance = -log(max(1.0 - random01(rng), 1e-7)) / meanSigmaT;
    let internalRay = Ray(origin, RAY_BIAS, direction, 1e30);
    let boundary = traceScene(internalRay, entry.instanceIndex);
    let boundaryDistance = select(1e30, boundary.distance, boundary.triangleIndex != INVALID_INDEX);

    if (boundaryDistance < freeDistance) {
      throughput *= exp((vec3<f32>(meanSigmaT) - sigmaT) * boundaryDistance);
      var outwardNormal = boundary.normal;
      if (dot(direction, outwardNormal) < 0.0) outwardNormal = -outwardNormal;
      let cosIncident = clamp(dot(direction, outwardNormal), 0.0, 1.0);
      let ior = material.sigmaAAndIOR.w;
      let sinTransmittedSquared = ior * ior * max(1.0 - cosIncident * cosIncident, 0.0);
      let totalInternalReflection = sinTransmittedSquared >= 1.0;
      let fresnel = select(fresnelDielectric(cosIncident, ior), 1.0, totalInternalReflection);
      if (totalInternalReflection || random01(rng) < fresnel) {
        direction = normalize(reflect(direction, outwardNormal));
        origin = boundary.position - outwardNormal * RAY_BIAS;
      } else {
        direction = normalize(refract(direction, -outwardNormal, ior));
        return SSSResult(
          boundary.position + outwardNormal * RAY_BIAS,
          outwardNormal,
          direction,
          throughput,
          select(0u, 1u, length(direction) > EPSILON)
        );
      }
    } else {
      let attenuation = exp((vec3<f32>(meanSigmaT) - sigmaT) * freeDistance);
      throughput *= attenuation * sigmaS / max(meanSigmaT, 1e-6);
      origin += direction * freeDistance;
      direction = sampleHenyeyGreenstein(direction, material.sigmaSAndG.w, rng);
    }
    if (max(throughput.r, max(throughput.g, throughput.b)) < 1e-5) {
      return SSSResult(origin, -direction, direction, vec3<f32>(0.0), 0u);
    }
  }
  return SSSResult(origin, -direction, direction, throughput, 0u);
}

fn evaluateNextEvent(point: vec3<f32>, normal: vec3<f32>, viewDirection: vec3<f32>,
                     material: Material, isSubsurfaceExit: bool,
                     rng: ptr<function, u32>) -> vec3<f32> {
  if (parameters.lightCount == 0u) return vec3<f32>(0.0);
  let lightIndex = min(u32(random01(rng) * f32(parameters.lightCount)), parameters.lightCount - 1u);
  let sample = sampleDirectLight(point, lights[lightIndex]);
  if (sample.valid == 0u) return vec3<f32>(0.0);
  let noL = max(dot(normal, sample.direction), 0.0);
  if (noL <= 0.0) return vec3<f32>(0.0);
  let shadowRay = Ray(point + normal * RAY_BIAS, RAY_BIAS,
    sample.direction, sample.maxDistance);
  let occluder = traceScene(shadowRay, INVALID_INDEX);
  if (occluder.triangleIndex != INVALID_INDEX &&
      occluder.distance < sample.maxDistance) {
    return vec3<f32>(0.0);
  }
  var brdf = evaluateBRDF(material, normal, viewDirection, sample.direction).rgb;
  if (isSubsurfaceExit) {
    brdf = material.baseColorRoughness.rgb / PI;
  }
  return brdf * sample.radiance * noL * f32(parameters.lightCount);
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) invocation: vec3<u32>) {
  let rayIndex = invocation.x;
  if (rayIndex >= parameters.rayCount) return;
  var rng = hash32(rayIndex ^ parameters.frameIndex * 0x85ebca6bu ^ 0xc2b2ae35u);
  var ray = primaryRays[rayIndex];
  ray.direction = normalize(ray.direction);
  var throughput = vec3<f32>(1.0);
  var radiance = vec3<f32>(0.0);

  for (var bounce = 0u; bounce < parameters.maxBounces; bounce += 1u) {
    let hit = traceScene(ray, INVALID_INDEX);
    if (hit.triangleIndex == INVALID_INDEX || hit.materialId >= parameters.materialCount) {
      radiance += throughput * parameters.environmentRadiance.rgb;
      break;
    }
    let material = evaluateMaterialTextures(materials[hit.materialId], hit.uv);
    radiance += throughput * material.emissionMetalness.rgb;

    var surfacePosition = hit.position;
    var surfaceNormal = normalize(hit.shadingNormal);
    if (dot(surfaceNormal, -ray.direction) < 0.0) surfaceNormal = -surfaceNormal;
    var viewDirection = normalize(-ray.direction);
    var exitSubsurface = false;

    if (material.subsurfaceParameters.x > 0.5) {
      let entryCosine = clamp(abs(dot(hit.normal, -ray.direction)), 0.0, 1.0);
      let entryFresnel = fresnelDielectric(entryCosine, material.sigmaAAndIOR.w);
      if (random01(&rng) < entryFresnel) {
        let entryNormal = select(hit.normal, -hit.normal, dot(ray.direction, hit.normal) > 0.0);
        let reflectedDirection = normalize(reflect(ray.direction, entryNormal));
        ray = Ray(hit.position + entryNormal * RAY_BIAS, RAY_BIAS, reflectedDirection, 1e30);
        continue;
      }
      let sss = randomWalkSubsurface(hit, ray, material, &rng);
      if (sss.success == 0u) break;
      throughput *= sss.throughput;
      surfacePosition = sss.position;
      surfaceNormal = normalize(sss.normal);
      ray = Ray(
        surfacePosition,
        RAY_BIAS,
        normalize(sss.direction),
        1e30
      );
      radiance += throughput * evaluateNextEvent(
        surfacePosition, surfaceNormal, -ray.direction, material, true, &rng
      );
      continue;
    }

    radiance += throughput * evaluateNextEvent(
      surfacePosition, surfaceNormal, viewDirection, material, false, &rng
    );

    let next = sampleBRDF(material, surfaceNormal, viewDirection, &rng);
    if (next.pdf <= 1e-8 || dot(next.direction, surfaceNormal) <= 0.0) break;
    let evaluated = evaluateBRDF(material, surfaceNormal, viewDirection, next.direction);
    let noL = max(dot(surfaceNormal, next.direction), 0.0);
    throughput *= evaluated.rgb * noL / max(next.pdf, 1e-8);
    if (any(throughput != throughput) || max(throughput.r, max(throughput.g, throughput.b)) <= 1e-8) break;

    if (bounce >= 3u) {
      let survival = clamp(max(throughput.r, max(throughput.g, throughput.b)), 0.05, 0.95);
      if (random01(&rng) > survival) break;
      throughput /= survival;
    }
    ray = Ray(
      surfacePosition + surfaceNormal * RAY_BIAS,
      RAY_BIAS,
      next.direction,
      1e30
    );
  }
  outputRadiance[rayIndex] = vec4<f32>(radiance, 1.0);
}

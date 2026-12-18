struct LightClusterBounds {
  minimum: vec4<u32>,
  maximum: vec4<u32>,
};

struct ClusterConfiguration {
  dimensions: vec4<u32>,
  limits: vec4<u32>,
};

@group(0) @binding(0) var<storage, read> lightBounds: array<LightClusterBounds>;
@group(0) @binding(1) var<storage, read_write> clusterCounts: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> clusterLightIndices: array<u32>;
@group(0) @binding(3) var<storage, read_write> overflowFlag: atomic<u32>;
@group(0) @binding(4) var<uniform> config: ClusterConfiguration;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let lightIndex = global_id.x;
  let lightCount = config.dimensions.w;
  if (lightIndex >= lightCount) {
    return;
  }

  let dimensions = config.dimensions.xyz;
  let capacityPerCluster = config.limits.x;
  let light = lightBounds[lightIndex];

  for (var z = light.minimum.z; z <= light.maximum.z; z += 1u) {
    for (var y = light.minimum.y; y <= light.maximum.y; y += 1u) {
      for (var x = light.minimum.x; x <= light.maximum.x; x += 1u) {
        let clusterIndex = x + dimensions.x * (y + dimensions.y * z);
        let slot = atomicAdd(&clusterCounts[clusterIndex], 1u);
        if (slot < capacityPerCluster) {
          let outputIndex = clusterIndex * capacityPerCluster + slot;
          clusterLightIndices[outputIndex] = lightIndex;
        } else {
          atomicStore(&overflowFlag, 1u);
        }
      }
    }
  }
}
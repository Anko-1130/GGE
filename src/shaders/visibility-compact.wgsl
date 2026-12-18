struct DrawConfiguration {
  itemCount: u32,
  vertexCount: u32,
  firstVertex: u32,
  firstInstance: u32,
};

@group(0) @binding(0) var<storage, read> visibilityFlags: array<u32>;
@group(0) @binding(1) var<storage, read_write> visibleIndices: array<u32>;
@group(0) @binding(2) var<storage, read_write> visibleCounter: atomic<u32>;
@group(0) @binding(3) var<storage, read_write> indirectArguments: array<u32>;
@group(0) @binding(4) var<uniform> config: DrawConfiguration;

@compute @workgroup_size(64)
fn compact(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let index = global_id.x;
  if (index >= config.itemCount) {
    return;
  }
  if (visibilityFlags[index] != 0u) {
    let outputIndex = atomicAdd(&visibleCounter, 1u);
    visibleIndices[outputIndex] = index;
  }
}

@compute @workgroup_size(1)
fn finalizeIndirectArguments() {
  indirectArguments[0] = config.vertexCount;
  indirectArguments[1] = atomicLoad(&visibleCounter);
  indirectArguments[2] = config.firstVertex;
  indirectArguments[3] = config.firstInstance;
}
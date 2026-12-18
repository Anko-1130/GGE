struct CullingData {
  count: u32,
  padding0: u32,
  padding1: u32,
  padding2: u32,
  planes: array<vec4<f32>, 6>,
};

@group(0) @binding(0) var<storage, read> spheres: array<vec4<f32>>;
@group(0) @binding(1) var<storage, read_write> visibility: array<u32>;
@group(0) @binding(2) var<uniform> culling: CullingData;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) global_id: vec3<u32>) {
  let index = global_id.x;
  if (index >= culling.count) {
    return;
  }

  let sphere = spheres[index];
  var visible = true;
  for (var plane_index = 0u; plane_index < 6u; plane_index += 1u) {
    let plane = culling.planes[plane_index];
    if (dot(plane.xyz, sphere.xyz) + plane.w < -sphere.w) {
      visible = false;
      break;
    }
  }
  visibility[index] = select(0u, 1u, visible);
}
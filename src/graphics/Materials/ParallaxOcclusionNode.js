import {
  Break,
  Fn,
  If,
  Loop,
  float,
  int,
  max,
  mix,
  sign,
  texture,
  uv,
  positionViewDirection,
  TBNViewMatrix
} from "three/tsl";

function validateOptions(heightMap, options) {
  if (!heightMap?.isTexture) throw new TypeError("POM requires a valid height texture.");
  if (!options || typeof options !== "object" || Array.isArray(options)) {
    throw new TypeError("POM options must be an object.");
  }
  const {
    heightScale = 0.04,
    minLayers = 8,
    maxLayers = 32
  } = options;
  if (!Number.isFinite(heightScale) || heightScale < 0 || heightScale > 0.2) {
    throw new RangeError("POM heightScale must be finite and in [0, 0.2].");
  }
  if (!Number.isSafeInteger(minLayers) || !Number.isSafeInteger(maxLayers) ||
      minLayers < 2 || maxLayers < minLayers || maxLayers > 64) {
    throw new RangeError("POM layer range must satisfy 2 <= minLayers <= maxLayers <= 64.");
  }
  return Object.freeze({ heightScale, minLayers, maxLayers });
}

/**
 * Produces a view-dependent parallax-occlusion UV node. The height texture
 * convention is linear [0,1], with white representing the topmost surface.
 * This is a fragment-space apparent-depth approximation, not displaced
 * geometry and therefore cannot alter silhouettes or cast geometric shadows.
 */
export function createParallaxOcclusionUV(heightMap, baseUV = uv(), options = {}) {
  const config = validateOptions(heightMap, options);
  if (!baseUV?.isNode) throw new TypeError("POM baseUV must be a TSL node.");

  if (config.heightScale === 0) return baseUV;

  return Fn(() => {
    const tangentView = positionViewDirection.mul(TBNViewMatrix).normalize().toVar("pomTangentView");
    const absViewZ = tangentView.z.abs();
    const safeViewZ = tangentView.z.sign().mul(max(absViewZ, float(0.05)));

    const layerCount = mix(
      float(config.maxLayers),
      float(config.minLayers),
      absViewZ.clamp(0, 1)
    );
    const layerDepthStep = float(1).div(layerCount);
    const uvStep = tangentView.xy.div(safeViewZ)
      .mul(float(config.heightScale))
      .div(layerCount)
      .toVar("pomUvStep");

    const currentUV = baseUV.toVar("pomCurrentUV");
    const currentLayerDepth = float(0).toVar("pomLayerDepth");
    const sampledHeight = float(texture(heightMap, currentUV).r).toVar("pomSampledHeight");

    Loop(int(config.maxLayers), ({ i }) => {
      If(i.greaterThanEqual(layerCount), () => Break());
      const surfaceDepth = float(1).sub(sampledHeight);
      If(currentLayerDepth.greaterThan(surfaceDepth), () => Break());

      currentUV.subAssign(uvStep);
      currentLayerDepth.addAssign(layerDepthStep);
      sampledHeight.assign(texture(heightMap, currentUV).r);
    });

    const previousUV = currentUV.add(uvStep);
    const afterSurfaceDepth = float(1).sub(sampledHeight);
    const beforeSurfaceDepth = float(1).sub(texture(heightMap, previousUV).r);
    const afterDepth = afterSurfaceDepth.sub(currentLayerDepth);
    const beforeDepth = beforeSurfaceDepth.sub(currentLayerDepth.sub(layerDepthStep));
    const depthDifference = afterDepth.sub(beforeDepth);
    const safeDenominator = sign(depthDifference).mul(
      max(depthDifference.abs(), float(1e-5))
    );
    const interpolation = afterDepth.div(safeDenominator).clamp(0, 1);

    return mix(currentUV, previousUV, interpolation);
  })();
}


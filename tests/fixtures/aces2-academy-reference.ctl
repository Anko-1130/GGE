// SPDX-License-Identifier: Apache-2.0
// Numeric probes for the official Academy ACES 2 target initialization.
// Input channels encode target (0/0.5/1), table index (0..361)/361,
// and selector (0..6)/6. Loops decode the values without unsupported casts.
import "Lib.Academy.Utilities";
import "Lib.Academy.Tonescale";
import "Lib.Academy.OutputTransform";

const Chromaticities REC709 = {
  {0.6400,0.3300},{0.3000,0.6000},{0.1500,0.0600},{0.3127,0.3290}
};
const Chromaticities P3 = {
  {0.6800,0.3200},{0.2650,0.6900},{0.1500,0.0600},{0.3127,0.3290}
};
const Chromaticities REC2020 = {
  {0.7080,0.2920},{0.1700,0.7970},{0.1310,0.0460},{0.3127,0.3290}
};
const ODTParams ODT_REC709 = init_ODTParams(100.0, REC709);
const ODTParams ODT_P3 = init_ODTParams(1000.0, P3);
const ODTParams ODT_REC2020 = init_ODTParams(1000.0, REC2020);

void main(
  input varying float rIn,
  input varying float gIn,
  input varying float bIn,
  output varying float rOut,
  output varying float gOut,
  output varying float bOut,
  output varying float aOut,
  input varying float aIn = 1.0
) {
  ODTParams p = ODT_REC709;
  if (rIn > 0.25 && rIn < 0.75) p = ODT_P3;
  if (rIn >= 0.75) p = ODT_REC2020;

  int selector = 0;
  for (int candidate = 0; candidate <= 6; candidate = candidate + 1) {
    float candidateValue = candidate;
    if (abs(bIn - candidateValue / 6.0) < 0.0001) selector = candidate;
  }

  rOut = 0.0; gOut = 0.0; bOut = 0.0;
  for (int index = 0; index < 362; index = index + 1) {
    float indexValue = index;
    if (abs(gIn - indexValue / 361.0) < 0.0001) {
      if (selector >= 0 && selector <= 3 && index < 9) {
        int row = index / 3;
        int col = index - row * 3;
        if (selector == 0) {
          rOut = p.input_params.MATRIX_RGB_to_CAM16_c[row][col];
          gOut = p.reach_params.MATRIX_RGB_to_CAM16_c[row][col];
          bOut = p.limit_params.MATRIX_RGB_to_CAM16_c[row][col];
        } else if (selector == 1) {
          rOut = p.input_params.MATRIX_CAM16_c_to_RGB[row][col];
          gOut = p.reach_params.MATRIX_CAM16_c_to_RGB[row][col];
          bOut = p.limit_params.MATRIX_CAM16_c_to_RGB[row][col];
        } else if (selector == 2) {
          rOut = p.input_params.MATRIX_cone_response_to_Aab[row][col];
          gOut = p.reach_params.MATRIX_cone_response_to_Aab[row][col];
          bOut = p.limit_params.MATRIX_cone_response_to_Aab[row][col];
        } else {
          rOut = p.input_params.MATRIX_Aab_to_cone_response[row][col];
          gOut = p.reach_params.MATRIX_Aab_to_cone_response[row][col];
          bOut = p.limit_params.MATRIX_Aab_to_cone_response[row][col];
        }
      } else if (selector == 4) {
        rOut = p.TABLE_reach_M[index];
      } else if (selector == 5) {
        rOut = p.TABLE_gamut_cusps[index][0];
        gOut = p.TABLE_gamut_cusps[index][1];
        bOut = p.TABLE_gamut_cusps[index][2];
      } else if (selector == 6) {
        rOut = p.TABLE_upper_hull_gamma[index];
      }
      break;
    }
  }
  aOut = aIn;
}

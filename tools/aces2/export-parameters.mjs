import { generateACES2TargetParameters } from "../../src/graphics/Color/ACES2Parameters.js";

const result = {};
for (const target of ["rec709", "p3", "rec2020"]) {
  const p = generateACES2TargetParameters(target);
  result[target] = {
    jmh: p.jmh,
    reachM: p.reachM,
    cuspTable: p.cuspTable,
    upperGamma: p.upperGamma
  };
}
process.stdout.write(JSON.stringify(result));

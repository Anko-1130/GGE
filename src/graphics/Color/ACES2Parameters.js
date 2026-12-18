// SPDX-License-Identifier: Apache-2.0
// Copyright Contributors to the ACES Project.
// GGE implementation of Academy ACES Core OutputTransform parameter initialization.
// Reference: aces-aswf/aces-core, Lib.Academy.OutputTransform.ctl,
// Lib.Academy.Tonescale.ctl and Lib.Academy.Utilities.ctl.
const PI = Math.PI;
const TABLE_SIZE = 360;
const BASE = 1;
const TOTAL = 362;
const GAMMA = 0.59 * (1.48 + Math.sqrt(20 / 100));
const SURROUND_C = 0.9;
const CAM16_PRI = {
  red: [0.8336, 0.1735], green: [2.3854, -1.4659],
  blue: [0.087, -0.125], white: [0.333, 0.333]
};
const AP0 = {
  red: [0.7347, 0.2653], green: [0, 1], blue: [0.0001, -0.077],
  white: [0.32168, 0.33767]
};
const AP1 = {
  red: [0.713, 0.293], green: [0.165, 0.830], blue: [0.128, 0.044],
  white: [0.32168, 0.33767]
};
export const ACES2_TARGETS = Object.freeze({
  rec709: Object.freeze({ name: "Rec.709 SDR", peakLuminance: 100, eotf: "sRGB",
    primaries: { red:[0.64,0.33], green:[0.30,0.60], blue:[0.15,0.06], white:[0.3127,0.3290] } }),
  p3: Object.freeze({ name: "P3-D65 HDR 1000 nit", peakLuminance: 1000, eotf: "PQ",
    primaries: { red:[0.68,0.32], green:[0.265,0.69], blue:[0.15,0.06], white:[0.3127,0.3290] } }),
  rec2020: Object.freeze({ name: "Rec.2020 HDR 1000 nit", peakLuminance: 1000, eotf: "PQ",
    primaries: { red:[0.708,0.292], green:[0.170,0.797], blue:[0.131,0.046], white:[0.3127,0.3290] } })
});
const clamp = (x,a,b)=>Math.max(a,Math.min(x,b));
const lerp = (a,b,t)=>a+(b-a)*t;
const dot = (a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const mulV = (v,m)=>m[0].map((_,j)=>v.reduce((s,x,i)=>s+x*m[i][j],0));
const mulM = (a,b)=>a.map(row=>b[0].map((_,j)=>row.reduce((s,x,k)=>s+x*b[k][j],0)));
const diag = v=>[[v[0],0,0],[0,v[1],0],[0,0,v[2]]];
function inverse(m) {
  const [[a,b,c],[d,e,f],[g,h,i]]=m;
  const det=a*(e*i-f*h)-b*(d*i-f*g)+c*(d*h-e*g);
  if (!Number.isFinite(det)||Math.abs(det)<1e-14) throw new RangeError("Singular ACES 2 matrix.");
  return [[(e*i-f*h)/det,(c*h-b*i)/det,(b*f-c*e)/det],
    [(f*g-d*i)/det,(a*i-c*g)/det,(c*d-a*f)/det],
    [(d*h-e*g)/det,(b*g-a*h)/det,(a*e-b*d)/det]];
}
function rgbToXYZ(p) {
  const [rx,ry]=p.red,[gx,gy]=p.green,[bx,by]=p.blue,[wx,wy]=p.white;
  const prim=[[rx,ry,1-rx-ry],[gx,gy,1-gx-gy],[bx,by,1-bx-by]];
  const white=[wx/wy,1,(1-wx-wy)/wy];
  const scale=mulV(white,inverse(prim));
  return prim.map((row,i)=>row.map(x=>x*scale[i]));
}
const XYZ_AP0=rgbToXYZ(AP0), XYZ_AP1=rgbToXYZ(AP1);
const AP0_TO_AP1=mulM(XYZ_AP0,inverse(XYZ_AP1));
const AP1_TO_AP0=mulM(XYZ_AP1,inverse(XYZ_AP0));
const BASE_AAB=[[2,1,1/9],[1,-12/11,1/9],[1/20,1/11,-2/9]];
function postFwd(x) {
  const q=Math.pow(Math.abs(x),0.42);
  return Math.sign(x)*q/(2713+q);
}
function postInv(x) {
  const a=Math.min(Math.abs(x),0.99);
  return Math.sign(x)*Math.pow(2713*a/Math.max(1-a,1e-12),1/0.42);
}
function makeJMhParams(primaries) {
  const rgbXYZ=rgbToXYZ(primaries);
  const camXYZtoRGB=inverse(rgbToXYZ(CAM16_PRI));
  const whiteXYZ=[100*primaries.white[0]/primaries.white[1],100,
    100*(1-primaries.white[0]-primaries.white[1])/primaries.white[1]];
  const yWhite=100;
  const rgbWhite=mulV(whiteXYZ,camXYZtoRGB);
  const k=1/(5*100+1),k4=k*k*k*k;
  const FL=0.2*k4*(5*100)+0.1*Math.pow(1-k4,2)*Math.pow(5*100,1/3);
  const FLn=FL/100;
  const D=rgbWhite.map(x=>FLn*yWhite/x);
  const rgbA=rgbWhite.map((x,i)=>postFwd(D[i]*x));
  const cone=BASE_AAB.map(row=>row.map(x=>x*400));
  const Aw=cone[0][0]*rgbA[0]+cone[1][0]*rgbA[1]+cone[2][0]*rgbA[2];
  const AwJ=postFwd(FL);
  const rgbToCam=mulM(mulM(rgbXYZ,camXYZtoRGB),mulM(diag([100,100,100]),diag(D)));
  const coneToAab=cone.map((row,i)=>[
    row[0]/Aw,row[1]*43*SURROUND_C,row[2]*43*SURROUND_C
  ]);
  return {
    rgbToCam,camToRgb:inverse(rgbToCam),coneToAab,aabToCone:inverse(coneToAab),
    FLn,cz:GAMMA,invCz:1/GAMMA,AwJ,invAwJ:1/AwJ
  };
}
function rgbToAab(rgb,p) {
  const lms=mulV(rgb,p.rgbToCam);
  return mulV(lms.map(postFwd),p.coneToAab);
}
function rgbToJMh(rgb,p) {
  const lms=mulV(rgb,p.rgbToCam);
  const aab=mulV(lms.map(postFwd),p.coneToAab);
  if(aab[0]<=0) return [0,0,0];
  return [100*Math.pow(aab[0],p.cz),Math.hypot(aab[1],aab[2]),
    ((Math.atan2(aab[2],aab[1])*180/PI)%360+360)%360];
}
function jmhToRgb(jmh,p) {
  const [J,M,h]=jmh,hr=h*PI/180;
  const aab=[Math.pow(Math.max(J/100,0),p.invCz),M*Math.cos(hr),M*Math.sin(hr)];
  return mulV(mulV(aab,p.aabToCone).map(postInv),p.camToRgb);
}
function achromaticJToY(J,p) {
  const A=Math.pow(Math.abs(J)/100,p.invCz);
  return postInv(p.AwJ*A)/p.FLn;
}
function yToAchromaticJ(Y,p) {
  const A=postFwd(Math.abs(Y)*p.FLn)*p.invAwJ;
  return Math.sign(Y)*100*Math.pow(Math.max(A,0),p.cz);
}
function initToneScale(n) {
  const nr=100,g=1.15,t1=0.04,c=0.18,cd=10.013,wg=0.14;
  const rHit=128+(896-128)*(Math.log(n/nr)/Math.log(10000/100));
  const m0=n/nr,m1=0.5*(m0+Math.sqrt(m0*(m0+4*t1)));
  const u=Math.pow((rHit/m1)/(rHit/m1+1),g),m=m1/u;
  const wi=Math.log(n/100)/Math.log(2),ct=cd/nr*(1+wi*wg);
  const gip=0.5*(ct+Math.sqrt(ct*(ct+4*t1)));
  const gipp2=-(m1*Math.pow(gip/m,1/g))/(Math.pow(gip/m,1/g)-1);
  const w2=c/gipp2,s2=w2*m1,u2=Math.pow((rHit/m1)/(rHit/m1+w2),g),m2=m1/u2;
  return {n,nr,g,t1,ct,s2,u2,m2,forwardLimit:8*rHit,
    inverseLimit:n/(u2*nr),logPeak:Math.log10(n/nr),rHit};
}
function toneFwd(x,t) {
  const f=t.m2*Math.pow(Math.max(0,x)/(x+t.s2),t.g);
  return Math.max(0,f*f/(f+t.t1))*t.nr;
}
function jToA(J,p){return Math.pow(J/100,p.invCz);}
function rgbToAabOnly(rgb,p) {
  const lms=mulV(rgb,p.rgbToCam);
  return mulV(lms.map(postFwd),p.coneToAab);
}
function unitCorner(i) {
  return [((i+1)%6)<3?1:0,((i+5)%6)<3?1:0,((i+3)%6)<3?1:0];
}
function anyBelowZero(rgb){return rgb.some(x=>x<0);}
function buildReachCorners(reach,p,ts,limitJ) {
  const limitA=jToA(limitJ,reach),tmp=[];
  for(let i=0;i<6;i++){
    const v=unitCorner(i);let lo=0,hi=ts.forwardLimit;
    while(hi-lo>1e-3){
      const mid=(lo+hi)/2,a=rgbToAabOnly(v.map(x=>x*mid),reach)[0];
      if(a<limitA)lo=mid;else hi=mid;
    }
    tmp.push(rgbToJMh(v.map(x=>x*hi),reach));
  }
  let min=tmp.reduce((best,x,i)=>x[2]<tmp[best][2]?i:best,0);
  const cycle=Array.from({length:6},(_,i)=>tmp[(i+min)%6]);
  const out=[cycle[5],...cycle,cycle[0]];
  out[0]=[...out[0]];out[7]=[...out[7]];
  out[0][2]-=360;out[7][2]+=360;
  return out;
}
function buildLimitCorners(limit,peak) {
  const tmp=Array.from({length:6},(_,i)=>unitCorner(i).map(x=>x*peak/100));
  const j=tmp.map(x=>rgbToJMh(x,limit));
  const min=j.reduce((best,x,i)=>x[2]<j[best][2]?i:best,0);
  const rgb=Array.from({length:6},(_,i)=>tmp[(i+min)%6]);
  const jm=Array.from({length:6},(_,i)=>j[(i+min)%6]);
  const rgbOut=[rgb[5],...rgb,rgb[0]],jmOut=[jm[5],...jm,jm[0]];
  jmOut[0]=[...jmOut[0]];jmOut[7]=[...jmOut[7]];
  jmOut[0][2]-=360;jmOut[7][2]+=360;
  return {rgb:rgbOut,jm:jmOut};
}
function sortedCornerHues(a,b) {
  const out=[];let i=1,j=1;
  while(i<7||j<7){
    const x=a[i][2],y=b[j][2];
    if(x===y){out.push(x);i++;j++;}
    else if(x<y){out.push(x);i++;}else{out.push(y);j++;}
  }
  if(out.length!==12) throw new Error("ACES 2 corner hue merge did not produce 12 entries.");
  return out;
}
function buildHueTable(hues) {
  const counts=new Array(12),table=new Array(TOTAL).fill(0);
  let minIndex=hues[0]===0?0:1,last=-1;
  for(let i=0;i<12;i++){
    let nominal=clamp(Math.floor(hues[i]+0.5),minIndex,359);
    if(last===nominal){
      if(i>1&&counts[i-2]!==counts[i-1]-1)counts[i-1]--;
      else nominal++;
    }
    counts[i]=Math.min(nominal,359);minIndex=nominal;last=minIndex;
  }
  let total=0;
  const interval=(samples,lower,upper,base)=>{
    const delta=(upper-lower)/samples;
    for(let i=0;i<samples;i++)table[base+i]=lower+i*delta;
  };
  interval(counts[0],0,hues[0],1);total+=counts[0];
  for(let i=1;i<12;i++){
    const samples=counts[i]-counts[i-1];
    interval(samples,hues[i-1],hues[i],total+1);total+=samples;
  }
  interval(360-total,hues[11],360,total+1);
  table[0]=table[360]-360;table[361]=table[1]+360;
  return table;
}
function displayCusp(hue,rgbCorners,jmCorners,params) {
  let upper=1;
  while(upper<8&&!(jmCorners[upper][2]>hue))upper++;
  const lower=upper-1;
  if(jmCorners[lower][2]===hue)return jmCorners[lower].slice(0,2);
  let lo=0,hi=1,sample;
  while(hi-lo>1e-7){
    const t=(lo+hi)/2;
    sample=rgbCorners[lower].map((x,i)=>lerp(x,rgbCorners[upper][i],t));
    const h=rgbToJMh(sample,params)[2];
    if(h<jmCorners[lower][2])hi=t;
    else if(h>=jmCorners[upper][2])lo=t;
    else if(h>hue)hi=t;
    else lo=t;
  }
  const t=(lo+hi)/2;
  sample=rgbCorners[lower].map((x,i)=>lerp(x,rgbCorners[upper][i],t));
  return rgbToJMh(sample,params).slice(0,2);
}
function buildCuspTable(hues,rgb,jm,limit) {
  const table=new Array(TOTAL);
  for(let i=1;i<TOTAL;i++){
    const [J,M]=displayCusp(hues[i],rgb,jm,limit);
    table[i]=[J,M*(1+0.27*0.12),hues[i]];
  }
  table[0]=[table[360][0],table[360][1],hues[0]];
  table[361]=[table[1][0],table[1][1],hues[361]];
  return table;
}
function reachMAt(limitJ,h,params) {
  let lo=0,hi=50,outside=false;
  while(!outside&&hi<1300){
    outside=anyBelowZero(jmhToRgb([limitJ,hi,h],params));
    if(!outside){lo=hi;hi+=50;}
  }
  if(hi>=1300&&!outside)throw new Error("ACES 2 reach-M search exceeded official 1300 limit.");
  while(hi-lo>1e-2){
    const m=(hi+lo)/2;
    if(anyBelowZero(jmhToRgb([limitJ,m,h],params)))hi=m;else lo=m;
  }
  return hi;
}
function buildReachM(params,limitJ) {
  const table=new Array(TOTAL);
  for(let i=0;i<360;i++)table[i+1]=reachMAt(limitJ,i,params);
  table[0]=table[360];table[361]=table[1];
  return table;
}
function computeFocusJ(cuspJ,midJ,maxJ){return lerp(cuspJ,midJ,Math.min(1,1.3-cuspJ/maxJ));}
function focusGain(J,threshold,maxJ,dist){
  let gain=maxJ*dist;
  if(J>threshold){const a=Math.log10((maxJ-threshold)/Math.max(0.0001,maxJ-J));gain*=a*a+1;}
  return gain;
}
function solveJ(J,M,focus,maxJ,gain) {
  const ms=M/gain,a=ms/focus;
  if(J<focus){const b=1-ms,c=-J,det=b*b-4*a*c;return -2*c/(b+Math.sqrt(det));}
  const b=-(1+ms+maxJ*a),c=maxJ*ms+J,det=b*b-4*a*c;
  return -2*c/(b-Math.sqrt(det));
}
function vectorSlope(intersect,focus,maxJ,gain){
  const d=intersect<focus?intersect:maxJ-intersect;
  return d*(intersect-focus)/(focus*gain);
}
function lineBoundary(axisJ,slope,invGamma,maxJ,maxM,referenceJ){
  const shifted=referenceJ*Math.pow(axisJ/referenceJ,invGamma);
  return shifted*maxM/(maxJ-slope*maxM);
}
function sminScaled(a,b,ref){
  const s=0.12*ref,h=Math.max(s-Math.abs(a-b),0)/s;
  return Math.min(a,b)-h*h*h*s/6;
}
function boundaryM(cusp,maxJ,topInv,bottomInv,source,slope,cuspIntersect){
  const lower=lineBoundary(source,slope,bottomInv,cusp[0],cusp[1],cuspIntersect);
  const upper=lineBoundary(maxJ-source,-slope,topInv,maxJ-cusp[0],cusp[1],maxJ-cuspIntersect);
  return sminScaled(lower,upper,cusp[1]);
}
const TEST_POS=[0.01,0.1,0.5,0.8,0.99];
function gammaTestData(cusp,h,maxJ,midJ,focusDist){
  const threshold=lerp(cusp[0],maxJ,0.3),focus=computeFocusJ(cusp[0],midJ,maxJ);
  return TEST_POS.map(pos=>{
    const J=lerp(cusp[0],maxJ,pos),gain=focusGain(J,threshold,maxJ,focusDist);
    return {JMh:[J,cusp[1],h],source:solveJ(J,cusp[1],focus,maxJ,gain),
      slope:vectorSlope(solveJ(J,cusp[1],focus,maxJ,gain),focus,maxJ,gain),
      cuspIntersect:solveJ(cusp[0],cusp[1],focus,maxJ,gain)};
  });
}
function gammaFits(cusp,data,topInv,peak,maxJ,bottomInv,limit) {
  const lum=peak/100;
  for(const d of data){
    const m=boundaryM(cusp,maxJ,topInv,bottomInv,d.source,d.slope,d.cuspIntersect);
    const j=d.source+d.slope*m;
    const rgb=jmhToRgb([j,m,d.JMh[2]],limit);
    if(!(rgb[0]>lum||rgb[1]>lum||rgb[2]>lum))return false;
  }
  return true;
}
function buildUpperGamma(cuspTable,p) {
  const table=new Array(TOTAL);
  for(let i=1;i<=360;i++){
    const [J,M,h]=cuspTable[i],cusp=[J,M];
    const data=gammaTestData(cusp,h,p.limitJMax,p.midJ,p.focusDist);
    let low=0,high=0.4,found=false;
    while(!found&&high<5){
      found=gammaFits(cusp,data,1/high,p.peakLuminance,p.limitJMax,p.lowerHullGammaInv,p.limitParams);
      if(!found){low=high;high+=0.4;}
    }
    if(!found)throw new Error(`ACES 2 upper-hull gamma search failed at hue ${h}.`);
    while(high-low>1e-5){
      const g=(high+low)/2;
      if(gammaFits(cusp,data,1/g,p.peakLuminance,p.limitJMax,p.lowerHullGammaInv,p.limitParams))high=g;
      else low=g;
    }
    table[i]=1/high;
  }
  table[0]=table[360];table[361]=table[1];
  return table;
}
function hueSearchRange(hues) {
  let low=0,high=1;
  for(let i=1;i<=360;i++){
    const pos=Math.floor((((hues[i]%360)+360)%360)/360*362);
    const delta=i-pos;
    low=Math.min(low,delta);high=Math.max(high,delta+1);
  }
  return [low,high];
}
function targetToDisplayMatrix(limitPrimaries,displayPrimaries) {
  return mulM(rgbToXYZ(limitPrimaries),inverse(rgbToXYZ(displayPrimaries)));
}
function toWGSLMatrix(rowMajor) {
  // WGSL mat3x3 * vec3 uses column vectors; row-vector CTL matrices are
  // represented by their transpose, whose column-major bytes equal rowMajor.
  return rowMajor.flat().map(Math.fround);
}
export function generateACES2TargetParameters(target) {
  const config=typeof target==="string"?ACES2_TARGETS[target]:target;
  if(!config||!Number.isFinite(config.peakLuminance)||config.peakLuminance<100||config.peakLuminance>10000)
    throw new RangeError("ACES 2 target must define a peak luminance from 100 to 10000 nits.");
  const peak=config.peakLuminance,ts=initToneScale(peak);
  const inputParams=makeJMhParams(AP0),reachParams=makeJMhParams(AP1),limitParams=makeJMhParams(config.primaries);
  const limitJMax=yToAchromaticJ(peak,inputParams),modelGammaInv=1/GAMMA;
  const reachM=buildReachM(reachParams,limitJMax);
  const sat=Math.max(0.2,1.3-(1.3*0.69)*ts.logPeak);
  const satThr=0.5/peak,compr=2.4+(2.4*3.3)*ts.logPeak;
  const chromaScale=Math.pow(0.03379*peak,0.30596)-0.45135;
  const midJ=yToAchromaticJ(ts.ct*100,inputParams);
  const focusDist=1.35+1.35*1.75*ts.logPeak;
  const lowerHullGammaInv=1/(1.14+0.07*ts.logPeak);
  const reachCorners=buildReachCorners(reachParams, null, ts, limitJMax);
  const limitCorners=buildLimitCorners(limitParams,peak);
  const sorted=sortedCornerHues(reachCorners,limitCorners.jm);
  const hues=buildHueTable(sorted);
  const cuspTable=buildCuspTable(hues,limitCorners.rgb,limitCorners.jm,limitParams);
  const upperGamma=buildUpperGamma(cuspTable,{peakLuminance:peak,limitJMax,midJ,focusDist,lowerHullGammaInv,limitParams});
  const searchRange=hueSearchRange(hues);
  const displayMatrix=targetToDisplayMatrix(config.primaries,config.primaries);
  const serialJMh=p=>({
    rgbToCam:toWGSLMatrix(p.rgbToCam),camToRgb:toWGSLMatrix(p.camToRgb),
    coneToAab:toWGSLMatrix(p.coneToAab),aabToCone:toWGSLMatrix(p.aabToCone),
    fln:p.FLn,cz:p.cz,invCz:p.invCz,awJ:p.AwJ,invAwJ:p.invAwJ
  });
  return {
    schema:"gge.aces2.target.v1",source:"aces-aswf/aces-core Lib.Academy.OutputTransform.ctl",
    target:{name:config.name,peakLuminance:peak,eotf:config.eotf,primaries:config.primaries},
    matrices:{ap0ToAp1:toWGSLMatrix(AP0_TO_AP1),ap1ToAp0:toWGSLMatrix(AP1_TO_AP0),
      displayRgbFromLimitRgb:toWGSLMatrix(displayMatrix)},
    jmh:{input:serialJMh(inputParams),reach:serialJMh(reachParams),limit:serialJMh(limitParams)},
    toneScale:ts,limitJMax,modelGammaInv,reachM,cuspTable,upperGamma,hues,
    chroma:{sat,satThr,compr,chromaScale},gamut:{midJ,focusDist,lowerHullGammaInv,hueSearchRange:searchRange},
    tableLayout:{size:360,paddedSize:362,baseIndex:1,reachMIndex0:"entry 359",reachMIndex361:"entry 0"}
  };
}
export function generateAllACES2Targets() {
  return Object.fromEntries(Object.keys(ACES2_TARGETS).map(key=>[key,generateACES2TargetParameters(key)]));
}

export function packACES2WGSLTables(parameters) {
  if(parameters?.schema!=="gge.aces2.target.v1") throw new TypeError("Expected generated ACES 2 target parameters.");
  const gamutTable=parameters.cuspTable.map((entry,i)=>({
    cusp:[Math.fround(entry[2]),Math.fround(entry[0]),Math.fround(entry[1]),Math.fround(parameters.upperGamma[i])],
    reach:[Math.fround(parameters.reachM[i]),0,0,0]
  }));
  const finite=(values)=>values.every(Number.isFinite);
  for(const entry of gamutTable){
    if(!finite(entry.cusp)||!finite(entry.reach))throw new RangeError("ACES 2 gamut table contains non-finite values.");
  }
  return {
    gamutTable,
    reachTable:Float32Array.from(parameters.reachM,Math.fround),
    uniforms:{
      ap0ToAp1:Float32Array.from(parameters.matrices.ap0ToAp1,Math.fround),
      ap1ToAp0:Float32Array.from(parameters.matrices.ap1ToAp0,Math.fround),
      displayRgbFromLimitRgb:Float32Array.from(parameters.matrices.displayRgbFromLimitRgb,Math.fround),
      inputCam:parameters.jmh.input,limitCam:parameters.jmh.limit,
      peakNits:parameters.target.peakLuminance,
      paperWhiteNits:100,
      transfer:parameters.target.eotf==="PQ"?1:0,
      scaleWhite:1,
      toneScale:{
        n:parameters.toneScale.n,nr:parameters.toneScale.nr,g:parameters.toneScale.g,
        t1:parameters.toneScale.t1,ct:parameters.toneScale.ct,s2:parameters.toneScale.s2,
        u2:parameters.toneScale.u2,m2:parameters.toneScale.m2,
        forwardLimit:parameters.toneScale.forwardLimit
      },
      limitJMax:parameters.limitJMax,modelGammaInv:parameters.modelGammaInv,
      sat:parameters.chroma.sat,satThr:parameters.chroma.satThr,
      compr:parameters.chroma.compr,chromaScale:parameters.chroma.chromaScale,
      midJ:parameters.gamut.midJ,focusDist:parameters.gamut.focusDist,
      lowerHullGammaInv:parameters.gamut.lowerHullGammaInv,
      hueSearchRange:parameters.gamut.hueSearchRange
    }
  };
}

import assert from 'node:assert/strict';
import fs from 'node:fs';
import {dielectricToRefractiveIndex} from '../src/models/base';

const dir='.qa/stable_k_real';fs.mkdirSync(dir,{recursive:true});
const old=(eps1:number,eps2:number)=>{const norm=Math.hypot(eps1,eps2),n=Math.sqrt(Math.max(0,(norm+eps1)/2)),k=Math.sqrt(Math.max(0,(norm-eps1)/2));return{n,k,eps1,eps2};};
const real=[0,.01,1,2.25,2.5843587508970916,10,30],imaginary=[0,...[1e-12,1e-9,1e-7,1e-5,1e-3,.1,1,10].flatMap(x=>[x,-x])];
const rows:any[]=[];let accurateChecks=0,maxAccurateRelative=0,maxIdentityRelative=0,maxIdentityAbsolute=0;
for(const eps1 of [...real,-1e-12,-.01,-1,-2.25,-10,-30])for(const eps2 of imaginary){
 const before=old(eps1,eps2),after=dielectricToRefractiveIndex(eps1,eps2);
 assert.ok(Object.is(after.n,before.n),'n must remain bitwise equal');assert.ok(after.k>=0);assert.ok(Number.isFinite(after.n)&&Number.isFinite(after.k));
 if(eps1<0)assert.deepEqual(after,before,'negative epsilon1 branch is bitwise unchanged');
 if(eps2===0)assert.equal(after.k,before.k); // For negative epsilon1 the original absorbing k is retained.
 if(eps1>=0&&eps2===0)assert.equal(after.k,0);
 // Predeclared conservative regime for the old subtractive formula: |eps2|/eps1 >= 0.1.
 // This is a numerical inference for this test, not a fitting/default threshold.
 let accurateRelative:number|null=null;
 if(eps1>=0&&eps2!==0&&(eps1===0||Math.abs(eps2)>=.1*eps1)){
  accurateRelative=Math.abs(after.k-before.k)/before.k;assert.ok(accurateRelative<1e-12);accurateChecks++;maxAccurateRelative=Math.max(maxAccurateRelative,accurateRelative);
 }
 const identityAbsolute=Math.abs(2*after.n*after.k-Math.abs(eps2)),identityRelative=eps2===0?0:identityAbsolute/Math.abs(eps2);
 if(eps1>=0){assert.ok(identityRelative<=8*Number.EPSILON);maxIdentityRelative=Math.max(maxIdentityRelative,identityRelative);maxIdentityAbsolute=Math.max(maxIdentityAbsolute,identityAbsolute);}
 rows.push({eps1,eps2,before,after,accurateRelative,identityAbsolute,identityRelative});
}
assert.deepEqual(dielectricToRefractiveIndex(0,0),{n:0,k:0,eps1:0,eps2:0});
const examples=[
 {wavelength:200,eps1:2.5843587508970916,eps2:4.6566511413919996e-8},
 {wavelength:430,eps1:2.1883289020665617,eps2:3.10108665123372e-8},
 {wavelength:840,eps1:2.1393775503857855,eps2:6.430506187069628e-8},
].map(q=>{const before=old(q.eps1,q.eps2),after=dielectricToRefractiveIndex(q.eps1,q.eps2),expected=q.eps2/(2*after.n);assert.equal(after.k,expected);assert.ok(after.k>0);return{...q,before,after,expected,identityResidual:2*after.n*after.k-q.eps2};});
const result={nonnegativeEpsilon1Cases:real.length*imaginary.length,negativeEpsilon1Cases:6*imaginary.length,accurateChecks,maxAccurateRelative,maxIdentityRelative,maxIdentityAbsolute,examples,rows};
fs.writeFileSync(dir+'/stable-extinction-tests.json',JSON.stringify(result,null,2));
console.log('PASS n bitwise unchanged; old-accurate k agreement; epsilon1<0 unchanged; nonnegative/zero/finite contract; three small-epsilon2 examples');
console.log({accurateChecks,maxAccurateRelative,maxIdentityRelative,maxIdentityAbsolute,examples});

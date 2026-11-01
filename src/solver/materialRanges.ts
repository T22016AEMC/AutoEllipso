import type {Substrate,EllipsometryDataPoint} from '../types/ellipsometry';
import {getOxideMaterial,NATIVE_OXIDE_MATERIAL} from '../optics/oxideMaterials';
export function materialRangeWarnings(substrate:Substrate,points:Pick<EllipsometryDataPoint,'wavelength'|'aoi'>[]):string[] {
 const warnings:string[]=[];
 if(substrate.measured)for(const table of substrate.measured.tables) {
  const ws=table.points.map(p=>p.wavelength),lo=Math.min(...ws),hi=Math.max(...ws);
  const outside=points.filter(p=>(table.aoi===undefined||p.aoi===table.aoi)&&(p.wavelength<lo||p.wavelength>hi)).length;
  warnings.push(`實測基板 ${table.aoi??'n/k'}：有效範圍 ${lo}–${hi} nm；範圍外 ${outside} 點，禁止表格外插`);
 }
 if(substrate.oxide?.enabled) {
  const material=getOxideMaterial(substrate.oxide.material),{minWavelengthNm:lo,maxWavelengthNm:hi}=material.range;
  const count=points.filter(p=>p.wavelength<lo||p.wavelength>hi).length;
  if(count)warnings.push(`${material.name}：${count} 點超出公開有效範圍 ${lo}–${hi} nm；${substrate.oxide.material===NATIVE_OXIDE_MATERIAL?'使用解析公式延伸，未經驗證':'禁止表格外插'}`);
 }
 return warnings;
}

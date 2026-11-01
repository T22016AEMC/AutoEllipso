import type {EllipsometryProject,ExperimentDataset} from '../types/ellipsometry';
import {createBlankProject} from './defaultProjects';
import {withSubstrateOxide} from '../solver/substrateOxide';
import {NATIVE_OXIDE_MATERIAL} from '../optics/oxideMaterials';
const userSubstrate=(substrate:EllipsometryProject['substrate'])=>({...withSubstrateOxide(substrate,1,true,NATIVE_OXIDE_MATERIAL),oxide:{enabled:true,thicknessNm:1,material:NATIVE_OXIDE_MATERIAL,fit:false,minNm:0,maxNm:10}});

/** UI-only defaults; engine, benchmarks and imported JSON keep their existing semantics. */
export function createUserProject():EllipsometryProject {
  const project=createBlankProject();
  return {...project,fittingConfig:{...project.fittingConfig,fitWavelengthMin:undefined,fitWavelengthMax:undefined},substrate:userSubstrate(project.substrate)};
}

/** CSV starts a user project unless it is replacing measurements in an imported JSON project. */
export function projectWithImportedCsv(project:EllipsometryProject,dataset:ExperimentDataset,applyUserDefaults=true,resetUntouchedOxide=false):EllipsometryProject {
  return {...project,updatedAt:new Date().toISOString(),fittingResult:null,
    // New UI rule uses persisted userSet; existing callers retain their previous import semantics.
    substrate:applyUserDefaults&&project.substrate.modelId==='tabulated_si'&&(resetUntouchedOxide?!project.substrate.oxide?.userSet:!project.substrate.oxide)
      ?userSubstrate(project.substrate):project.substrate,
    experimentData:dataset,
    fittingConfig:{...project.fittingConfig,fitWavelengthMin:dataset.wavelengthMin,fitWavelengthMax:dataset.wavelengthMax,activeFitAois:[...dataset.angles]},
    visualizationSettings:{...project.visualizationSettings,selectedAoi:dataset.angles.length===1?dataset.angles[0]:'all'}};
}

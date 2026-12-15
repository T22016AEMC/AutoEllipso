import {
  executeDataStage, executeCoarseStage, executeCauchyStage, executeBsplineStage,
  executePhysicalStage, executeRebuildStage,
  type WorkflowRuntime, type DataStageOutput, type CoarseStageOutput,
  type CauchyStageOutput, type BsplineStageOutput,
} from './autoWorkflow';
import {parameterizeGenOsc} from './genOscWorkflow';

export interface WorkflowStageDefinition<I, O> {
  id: string;
  name: string;
  pages: string;
  description: string;
  /** 2–3 sentences on how to operate the page; only describes existing functions. Display only. */
  guidance?: string;
  available: boolean;
  invalidatedBy: readonly string[];
  execute: (input: I) => Promise<O>;
}
type DataInput={runtime:WorkflowRuntime};
type CoarseInput=DataInput&{data:DataStageOutput};
type CauchyInput=CoarseInput&{coarse:CoarseStageOutput};
type BsplineInput=CauchyInput&{cauchy:CauchyStageOutput};
type PhysicalInput=BsplineInput&{bspline:BsplineStageOutput};
function stage<I,O>(definition:WorkflowStageDefinition<I,O>){return definition;}

/** One execution registry for Automatic and the step-by-step manual workspace.
 * Gen-Osc remains inside the per-model physical loop; registration does not reorder it.
 */
export const workflowStages={
  data:stage({id:'data',name:'資料檢查',pages:'',available:true,invalidatedBy:['輸入資料','擬合範圍','AOI','基板與氧化層','膜層'],
    description:'檢查量測資料、角度與有效波長範圍，確認基板與氧化層設定。此步驟不調整光學參數。',
    guidance:'先核對資料點數、AOI、擬合波長範圍、基板與氧化層是否正確；範圍與 AOI 請在上方「擬合設定」修改。確認後按「執行」，再按「下一步」進入粗掃。手冊沒有對應的獨立頁碼，這是本程式的步驟。',
    execute:({runtime}:DataInput)=>executeDataStage(runtime)}),
  coarse:stage({id:'coarse',name:'粗掃',pages:'',available:true,invalidatedBy:['data','膜厚範圍','透明區範圍'],
    description:'以現有 Cauchy 初始模型掃描膜厚與折射率起點。保留自動流程的格點、範圍與計算順序，供下一步尋優使用。',
    guidance:'設定粗掃的膜厚下限與上限（nm）後按「執行」；圖為不同起點 n 的手冊 MSE 對膜厚曲線，最佳起點會交給 Cauchy 步驟。膜厚範圍改變後須重新執行。手冊沒有對應的獨立頁碼，這是本程式的步驟。',
    execute:({runtime,data}:CoarseInput)=>executeCoarseStage(runtime,data)}),
  cauchy:stage({id:'cauchy',name:'Cauchy',pages:'32–36、75',available:true,invalidatedBy:['coarse','透明區範圍','膜厚起點'],
    description:'在起始透明波段擬合 Cauchy 模型，建立膜厚與正常色散的起點。沿用自動流程的兩次尋優及起點選擇。',
    guidance:'在起始透明區最小／最大波長填入膜層透明的波段（留空＝自動），按「執行」擬合 Cauchy 的膜厚與 A／B／C。右側可對照 Ψ／Δ 實驗與模擬及 n／k；起始範圍變更後本步驟及其後步驟須重新執行。',
    execute:({runtime,data,coarse}:CauchyInput)=>executeCauchyStage(runtime,data,coarse)}),
  bspline:stage({id:'bspline',name:'B-Spline',pages:'70–78、163–165',available:true,invalidatedBy:['cauchy','解析度','KK 模式','介電函數限制'],
    description:'將 Cauchy 光學常數轉換為 B-spline，逐窗擴展至完整範圍。保存 KK OFF 與 KK ON 結果及採用理由；節點圖僅供檢視。',
    guidance:'設定解析度（eV）、KK 模式與是否強制 ε₂ 非負後按「執行」；程式逐窗擴展並保存 KK OFF 與 KK ON 兩次結果。下方可檢視採用理由、逐窗紀錄與分波段 MSE，節點唯讀不可拖曳；解析度或 KK 設定變更後須重新執行。',
    execute:({runtime,data,coarse,cauchy}:BsplineInput)=>executeBsplineStage(runtime,data,coarse,cauchy)}),
  genosc:stage({id:'genosc',name:'Gen-Osc',pages:'79–82、160',available:false,invalidatedBy:['bspline','振子模型設定'],
    description:'此步驟等流程統一後開放',
    execute:(input:Parameters<typeof parameterizeGenOsc>[0])=>parameterizeGenOsc(input)}),
  physical:stage({id:'physical',name:'物理模型最佳化',pages:'82',available:false,invalidatedBy:['genosc','物理模型設定'],
    description:'此步驟等流程統一後開放',
    execute:async({runtime,data,cauchy,bspline}:PhysicalInput)=>{
      const physical=await executePhysicalStage(runtime,data,cauchy,bspline);
      return executeRebuildStage(runtime,data,cauchy,bspline,physical);
    }}),
};
export type WorkflowStageId=keyof typeof workflowStages;
export const workflowStageList=Object.values(workflowStages);

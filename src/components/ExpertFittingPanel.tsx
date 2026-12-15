import React,{useMemo,useRef,useState} from 'react';
import type {EllipsometryProject,FittingConfig} from '../types/ellipsometry';
import {workflowStageList,type WorkflowStageId} from '../fitting/workflowStages';
import {manualSession,manualStagePreview} from '../fitting/manualStages';
import {clone,snapshot} from '../fitting/expertWorkflow';
import {modelRegistry} from '../modelRegistry/registry';
import type {WorkflowProgress} from '../fitting/autoWorkflow';
interface Props {project:EllipsometryProject;onChange:(p:EllipsometryProject)=>void;disabled:boolean;onCancel:()=>void;onRunStage:(stage:number,onProgress:(p:WorkflowProgress)=>void)=>Promise<void>}
const btn='expert-button border expert-border expert-card rounded';
const fmt=(v:number|null|undefined)=>v===null||v===undefined?'—':Number.isFinite(v)?v.toPrecision(6):'無法計算';
type Series={name:string;color:string;points:[number,number][];dots?:boolean};
function Curves({series,title,unit='nm',readOnly=false}:{series:Series[];title:string;unit?:string;readOnly?:boolean}){
  const pts=series.flatMap(s=>s.points).filter(p=>p.every(Number.isFinite));
  const xmin=pts.length?Math.min(...pts.map(p=>p[0])):0,xmax=pts.length?Math.max(...pts.map(p=>p[0])):1,ymin=Math.min(0,...pts.map(p=>p[1])),ymax=Math.max(1,...pts.map(p=>p[1]));
  const pos=([x,y]:[number,number])=>[40+(x-xmin)/Math.max(1e-12,xmax-xmin)*700,175-(y-ymin)/Math.max(1e-12,ymax-ymin)*145];
  return <figure className="expert-chart border expert-border rounded p-2">
      <figcaption>{title} · {series.map(s=>s.name).join('／')}</figcaption>
      <svg viewBox="0 0 780 200" role="img" aria-label={title} data-readonly={readOnly||undefined} className="w-full">
    <path d="M40 20V175H740" stroke="var(--card-border)" fill="none"/>
      <text x="0" y="25" fill="var(--text-muted)" fontSize="12">{fmt(ymax)}</text>
      <text x="0" y="175" fill="var(--text-muted)" fontSize="12">{fmt(ymin)}</text>
      <text x="40" y="195" fill="var(--text-muted)" fontSize="12">{fmt(xmin)} {unit}</text>
      <text x="640" y="195" fill="var(--text-muted)" fontSize="12">{fmt(xmax)} {unit}</text>
    {series.map(s=>
      <g key={s.name}>
      <polyline points={s.points.filter(p=>p.every(Number.isFinite)).map(p=>pos(p).join(',')).join(' ')} fill="none" stroke={s.color} strokeWidth="1.8"/>{s.dots&&s.points.filter(p=>p.every(Number.isFinite)).map((p,i)=>
      <circle key={i} cx={pos(p)[0]} cy={pos(p)[1]} r="2" fill={s.color}/>)}</g>)}</svg>
      </figure>;
}
export function ExpertFittingPanel({project,onChange,disabled,onCancel,onRunStage}:Props){
  const state=manualSession(project),config=project.fittingConfig;
  const [selected,setSelected]=useState(Math.min(5,state.stage)),[busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState<WorkflowProgress|null>(null);
  const [undo,setUndo]=useState<EllipsometryProject[]>([]),[redo,setRedo]=useState<EllipsometryProject[]>([]),[candidateName,setCandidateName]=useState('手動候選'),[viewAoi,setViewAoi]=useState(project.experimentData?.angles[0]??70);
  const latest=useRef(project);latest.current=project;
  const stage=workflowStageList[selected],id=stage.id as WorkflowStageId,locked=busy||disabled,record=state.records[id],coarse=state.checkpoints.coarse,cauchy=state.checkpoints.cauchy,bspline=state.checkpoints.bspline;
  const preview=useMemo(()=>manualStagePreview(project,id),[project,id]);
  const displayAoi=(project.experimentData?.angles??[]).includes(viewAoi)?viewAoi:project.experimentData?.angles[0]??viewAoi;
  const points=(preview?.points??project.experimentData?.points??[]).filter(p=>p.aoi===displayAoi).slice().sort((a,b)=>a.wavelength-b.wavelength),aois=project.experimentData?.angles??[];
  const fitMin=config.fitWavelengthMin??project.experimentData?.wavelengthMin,fitMax=config.fitWavelengthMax??project.experimentData?.wavelengthMax;
  const optical=useMemo(()=>{
    if(id==='data'||!preview)return [];
    if(id==='bspline'&&bspline)return bspline.manualFit?.curve??bspline.bsplineContinuousSpectrum;
    const l=preview.layers[0],model=modelRegistry.get(l.modelId),p=Object.fromEntries(Object.entries(l.parameters).map(([k,v])=>[k,v.current]));
    return [...new Set(preview.points.map(p=>p.wavelength))].sort((a,b)=>a-b).map(w=>({wavelength:w,...model!.calculate(w,p)}));
  },[id,preview,bspline]);
  function historySnapshot(p:EllipsometryProject){return {...p,expert:p.expert?{...p.expert,candidates:[]}:undefined,manualWorkflow:p.manualWorkflow?{...p.manualWorkflow,candidates:[]}:undefined};}
  function remember(p:EllipsometryProject){setUndo(u=>[...u.slice(-Math.max(1,Math.min(63,Math.floor(50000/Math.max(1,p.experimentData?.points.length??1))))),historySnapshot(p)]);setRedo([]);}
  function change(p:EllipsometryProject){remember(latest.current);onChange(p);}
  function settings(patch:Partial<FittingConfig>){change({...project,fittingConfig:{...config,...patch}});}
  function numeric(label:string,key:keyof FittingConfig,value:number|undefined){return <label className="flex flex-col gap-1">{label}<input aria-label={label} className="expert-input p-2 border expert-border rounded" type="number" step="any" disabled={locked} value={value??''} onChange={e=>{const v=e.target.value===''?undefined:e.target.valueAsNumber;if(v===undefined||Number.isFinite(v))settings({[key]:v});}}/>
      </label>;}
  function restored(p:EllipsometryProject){return {...p,expert:project.expert?{...(p.expert??project.expert),candidates:project.expert.candidates}:p.expert,manualWorkflow:p.manualWorkflow?{...p.manualWorkflow,candidates:state.candidates}:undefined};}
  async function run(){remember(project);setBusy(true);setError('');setProgress(null);try{await onRunStage(selected,setProgress);}catch(e){setError((e as Error).name==='AbortError'?'已停止執行；保留已完成的步驟。':`執行失敗：${(e as Error).message}`);}finally{setBusy(false);}}
  const prerequisite=selected>0&&selected<4&&!state.records[workflowStageList[selected-1].id as WorkflowStageId]?.valid;
  const nk=(curve:{wavelength:number;n:number;k:number}[]):Series[]=>[{name:'n',color:'var(--accent)',points:curve.map(p=>[p.wavelength,p.n])},{name:'k',color:'var(--primary)',points:curve.map(p=>[p.wavelength,p.k])}];
  return <div className="ui1-surface expert-panel expert-card expert-muted manual-stage-panel p-4" role="region" aria-label="手動分步擬合">
      <div className="expert-content max-w-[1500px] mx-auto space-y-3 text-sm">
    <h2 className="text-xl font-bold expert-text">手動分步擬合</h2>
    <nav className="expert-stages flex flex-wrap" aria-label="擬合步驟">{workflowStageList.map((s,i)=>
      <button key={s.id} type="button" disabled={locked} aria-current={selected===i?'step':undefined} className={`${btn} ${selected===i?'expert-stage-current':''}`} onClick={()=>{setSelected(i);setProgress(null);setError('');}}>{s.name}</button>)}</nav>
    <section data-stage-page={id} aria-label={`${stage.name}步驟`}>
      <h3 className="text-lg font-bold expert-text">{stage.name}</h3>
      <p>{stage.description}{stage.pages&&`（手冊第 ${stage.pages} 頁）`}</p>
      {stage.guidance&&<p data-testid="stage-guidance" className="expert-info">{stage.guidance}</p>}
      {!stage.available&&record?.reason&&<p role="status">上游變更：{record.reason}；此步驟尚未開放。</p>}
      {!stage.available?<p className="expert-info">此步驟等流程統一後開放</p>:<>
        <p role="status">{record?.valid?'此步驟已完成':record?.reason?`結果已失效：${record.reason}`:'尚未執行此步驟'}{prerequisite&&'；請先完成上一個步驟。'}</p>
        <div className="grid lg:grid-cols-[minmax(230px,1fr)_minmax(0,2fr)] gap-6 items-start">
      <div className="space-y-4" aria-label={`${stage.name}控制項`}>
          {id==='data'&&<dl className="space-y-3">
      <dt>量測資料點數</dt>
      <dd>{project.experimentData?.points.length??0}；擬合使用 {state.records.data?.valid?state.checkpoints.data?.fittingPoints.length:'—'} 點</dd>
      <dt>資料 AOI</dt>
      <dd>{aois.join('／')}°</dd>
      <dt>擬合 AOI</dt>
      <dd>{(config.activeFitAois??aois).join('／')}°</dd>
      <dt>擬合波長範圍</dt>
      <dd>{fitMin}–{fitMax} nm</dd>
      <dt>基板</dt>
      <dd>{project.substrate.measured?'實測裸晶圓 n/k 表':project.substrate.name}（{project.substrate.modelId}）</dd>
      <dt>氧化層</dt>
      <dd>{project.substrate.oxide?.enabled?`${project.substrate.oxide.material}，${project.substrate.oxide.thicknessNm} nm，${project.substrate.oxide.fit?'擬合':'固定'}`:'關閉'}</dd>
      <dt>設定來源</dt>
      <dd>與頂部「擬合設定」共用同一份設定；請在該處修改範圍與 AOI。</dd>{state.records.data?.valid&&state.checkpoints.data?.rangeWarnings.map((w,i)=>
      <dd key={i} role="alert">{w}</dd>)}</dl>}
          {id==='coarse'&&<>{numeric('粗掃膜厚下限（nm）','minThickness',config.minThickness??project.layers[0]?.thicknessMin)}{numeric('粗掃膜厚上限（nm）','maxThickness',config.maxThickness??project.layers[0]?.thicknessMax)}<p>粗掃起點：膜厚 {fmt(coarse?.bestCauchyT)} nm；Cauchy A {fmt(coarse?.bestCauchyA)}。使用自動流程既有格點。</p>
      </>}
          {id==='cauchy'&&<>{numeric('起始透明區最小波長（nm）','startingWavelengthMin',config.startingWavelengthMin)}{numeric('起始透明區最大波長（nm）','startingWavelengthMax',config.startingWavelengthMax)}<p>留空採自動規則。請選擇膜層透明的波段，例如有機膜常用 300–900 nm。</p>
      <p>粗掃起點膜厚 {fmt(coarse?.bestCauchyT)} nm；起點 n（Cauchy A）{fmt(coarse?.bestCauchyA)}。</p>
      <p>實際起始透明範圍：{coarse?`${fmt(Math.min(...coarse.cauchyScanPts.map(p=>p.wavelength)))}–${fmt(Math.max(...coarse.cauchyScanPts.map(p=>p.wavelength)))} nm`:'尚未執行粗掃'}</p>
      <p>擬合後 A／B／C：{fmt(cauchy?.finalCauchyA)}／{fmt(cauchy?.finalCauchyB)}／{fmt(cauchy?.finalCauchyC)}</p>{state.checkpoints.data?.startingRange.warning&&<p role="alert">{state.checkpoints.data.startingRange.warning}</p>}</>}
          {id==='bspline'&&<>{numeric('解析度（eV）','bsplineResolutionEv',config.bsplineResolutionEv??.3)}<label className="block">KK 模式<select aria-label="手動 KK 模式" className="expert-input p-2 border expert-border rounded w-full" disabled={locked} value={config.bsplineKkMode??(config.bsplineKk===undefined?'auto':config.bsplineKk?'on':'off')} onChange={e=>settings({bsplineKkMode:e.target.value as FittingConfig['bsplineKkMode'],bsplineKk:undefined})}>
      <option value="auto">自動採用</option>
      <option value="off">強制 OFF</option>
      <option value="on">強制 ON</option>
      </select>
      </label>
      <label className="block">
      <input type="checkbox" disabled={locked} checked={config.bsplineForcePositive??true} onChange={e=>settings({bsplineForcePositive:e.target.checked})}/> 強制 ε₂ 非負</label>
      <label className="block">
      <input type="checkbox" disabled={locked} checked={config.bsplineTransparentMin!==undefined||config.bsplineTransparentMax!==undefined} onChange={e=>settings({bsplineTransparentMin:e.target.checked?fitMin:undefined,bsplineTransparentMax:e.target.checked?fitMax:undefined})}/> 假設透明區（ε₂ 固定為零）</label>{(config.bsplineTransparentMin!==undefined||config.bsplineTransparentMax!==undefined)&&<>{numeric('透明區最小波長（nm）','bsplineTransparentMin',config.bsplineTransparentMin)}{numeric('透明區最大波長（nm）','bsplineTransparentMax',config.bsplineTransparentMax)}</>}<label className="block">
      <input type="checkbox" disabled={locked} checked={config.bsplineGlobalNk??false} onChange={e=>settings({bsplineGlobalNk:e.target.checked})}/> 全域 n×k 起點格點</label>
      <p>使用方法：{config.bsplineMethod==='legacy'?'舊版對照':'手冊 ε／KK 方法'}；節點唯讀，不可拖曳。</p>
      </>}
        </div>
      <div className="space-y-4 min-w-0" aria-label={`${stage.name}圖表`}>
          <label>顯示角度<select aria-label="顯示角度" className="expert-input p-2 border expert-border rounded" value={displayAoi} onChange={e=>setViewAoi(+e.target.value)}>{aois.map(a=>
      <option key={a} value={a}>{a}°</option>)}</select>
      </label>
          {id==='coarse'&&record?.valid&&coarse&&<Curves title="粗掃膜厚與手冊 MSE" series={[...new Set(coarse.scanResults.map(q=>q.initialN))].map((a,i)=>({name:`起點 n=${a}`,color:['var(--accent)','var(--primary)','#c084fc','#fb923c'][i%4],points:coarse.scanResults.filter(q=>q.initialN===a).slice().sort((a,b)=>a.thicknessNm-b.thicknessNm).map(q=>[q.thicknessNm,q.manualMse??NaN])}))}/>}
          {optical.length>0&&<Curves title="光學常數 n／k" series={nk(optical)}/>}
          {(['psi','delta'] as const).map(key=>
      <Curves key={key} title={`${key==='psi'?'Ψ':'Δ'} 實驗與模擬（度）`} series={[{name:'實驗',color:'var(--measurement)',dots:true,points:points.map(p=>[p.wavelength,key==='psi'?p.psiExp:p.deltaExp])},...(id!=='data'&&preview?[{name:'模擬',color:'var(--accent)',points:points.map(p=>[p.wavelength,(key==='psi'?p.psiCalc:p.deltaCalc)??NaN] as [number,number])}]:[])]}/>)}
        </div>
      </div>
        {id==='bspline'&&record?.valid&&bspline&&<div className="space-y-4" aria-label="B-Spline 擴展與兩次結果">{bspline.manualFit?<>
          <p>採用 KK {bspline.manualFit.selection.selected==='on'?'ON':'OFF'}：{bspline.manualFit.selection.mode==='auto'?'KK ON 手冊 MSE 不高於 KK OFF 的 1.25 倍時採用 ON，否則採用 OFF。':`使用者強制 KK ${bspline.manualFit.selection.selected==='on'?'ON':'OFF'}。`}比值 {fmt(bspline.manualFit.selection.ratio)}</p>
          {(['off','on'] as const).map(pass=>{const result=bspline.manualFit!.passes[pass],last=result.records.at(-1)!;return <section key={pass} className="border expert-border p-3" aria-label={`KK ${pass.toUpperCase()} 結果`}>
      <h4>KK {pass.toUpperCase()} · 膜厚 {fmt(result.layer.thickness)} nm · 手冊 MSE {fmt(last.manualMse.mse)}</h4>
      <p>分波段 MSE（未扣自由度）：{last.bands.map(b=>`${b.range} nm：${fmt(b.mse)}`).join('；')}</p>
      <Curves title={`KK ${pass.toUpperCase()} 光學常數`} series={nk(result.curve)}/>
      <Curves title={`KK ${pass.toUpperCase()} 節點（唯讀）`} unit="eV" readOnly series={[{name:'ε₂ 控制係數',color:'var(--primary)',dots:true,points:last.energyNodesEv.map((e,i)=>[e,last.coefficients[`e2_${i}`]])},...(pass==='off'?[{name:'ε₁ 控制係數',color:'var(--accent)',dots:true,points:last.energyNodesEv.map((e,i)=>[e,last.coefficients[`e1_${i}`]] as [number,number])}]:[])]}/>
      <table className="w-full text-left">
      <caption>逐窗擴展紀錄</caption>
      <thead>
      <tr>
      <th>波長（nm）</th>
      <th>節點</th>
      <th>膜厚</th>
      <th>手冊 MSE</th>
      <th>迭代</th>
      <th>狀態</th>
      </tr>
      </thead>
      <tbody>{result.records.map((r,i)=>
      <tr key={i}>
      <td>{r.wavelengthRangeNm.map(fmt).join('–')}</td>
      <td>{r.knots}</td>
      <td>{fmt(r.thicknessNm)}</td>
      <td>{fmt(r.manualMse.mse)}</td>
      <td>{r.iterations}</td>
      <td>{r.converged?'已收斂':r.status==='max_iter'?'達迭代上限':'未收斂'}</td>
      </tr>)}</tbody>
      </table>
      </section>;})}
        </>:<p>舊版對照方法；擴展窗共 {bspline.rangeExpansionHistory.length} 個，節點數 {bspline.activeKnots.length}。</p>}</div>}
        <div className="expert-metrics flex flex-wrap gap-4" role="status" aria-label="步驟結果指標">
      <b>手冊 MSE {fmt(preview?.manualMse.mse)}</b>
      <span>膜厚 {fmt(preview?.layers[0]?.thickness)} nm</span>
      <span>分波段 MSE（未扣自由度）：{preview?.bands.map(b=>`${b.range} nm：${fmt(b.mse)}`).join('；')??'—'}</span>
      </div>
      <details>
      <summary>詳細</summary>
      <p>Raw MSE（deg²）：{fmt(preview?.raw.rawMse)}；約化 χ²：{fmt(preview?.raw.reducedChiSquare)}；擬合點數 {preview?.manualMse.n??'—'}；參數數 {preview?.manualMse.m??'—'}。</p>
      </details>
      </>}
      {busy&&<p role="status">{stage.name}執行中；迭代 {progress?.iteration??0}；{config.fitObjective==='psiDelta'?'目前舊 Ψ／Δ 最佳化指標':'目前手冊 MSE'} {fmt(progress?.currentMse)}；膜厚 {fmt(progress?.currentThickness)} nm{progress?.bsplineKnots!==undefined&&`；節點 ${progress.bsplineKnots}`}{id==='bspline'&&progress?.message.startsWith('ε B-spline')&&`；擴展範圍 ${progress.message.match(/[\d.]+–[\d.]+ nm/)?.[0]??'更新中'}`}</p>}{error&&<p role="alert">{error}</p>}
    </section>
    <footer className="manual-stage-actions flex flex-wrap gap-2 items-center" aria-label="步驟操作">
      <button className={btn} disabled={locked||!stage.available||!!prerequisite} onClick={run}>執行</button>
      <button className={btn} disabled={locked||selected===0} onClick={()=>setSelected(i=>i-1)}>上一步</button>
      <button className={btn} disabled={locked||selected===5} onClick={()=>setSelected(i=>i+1)}>下一步</button>
      <button className={`${btn} expert-stop`} disabled={!busy} onClick={onCancel}>停止</button>
      <button className={btn} disabled={locked||!undo.length} onClick={()=>{const p=undo.at(-1)!;setRedo(r=>[...r,historySnapshot(project)]);setUndo(u=>u.slice(0,-1));onChange(restored(p));}}>復原</button>
      <button className={btn} disabled={locked||!redo.length} onClick={()=>{const p=redo.at(-1)!;setUndo(u=>[...u,historySnapshot(project)]);setRedo(r=>r.slice(0,-1));onChange(restored(p));}}>重做</button>
      <input aria-label="候選名稱" className="expert-input border expert-border p-2 rounded" value={candidateName} onChange={e=>setCandidateName(e.target.value)}/>
      <button className={btn} disabled={locked} onClick={()=>onChange({...project,manualWorkflow:{...state,candidates:[...state.candidates,{id:crypto.randomUUID(),name:candidateName,stage:selected,snapshot:snapshot({...project,manualWorkflow:{...state,candidates:[]}})}]}})}>儲存候選</button>{state.candidates.map(c=>
      <button className={btn} key={c.id} disabled={locked} onClick={()=>{remember(project);setSelected(c.stage);onChange(restored(clone(c.snapshot)));}}>還原 {c.name}</button>)}
    </footer>
  </div>
      </div>;
}

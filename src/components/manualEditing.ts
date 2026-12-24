import { addOsc, changeType, contextOf, deleteOsc, duplicateOsc, newOscFor, setParam, setThickness, type Ctx, type MModel } from '../autofit/manualFit';
import type { ModelEditorProps } from './ManualModelEditor';

/** The editor's callbacks on a model held by the caller. `apply(key, model)`: same key twice in a row = typing in one box (one undo step). */
export function editorHandlers(o: {
  getModel: () => MModel;
  apply: (key: string, m: MModel) => void;
  ctx: () => Ctx | null;
  /** The ε the table is matched to (new terms start where the table is farthest below it). */
  target: () => { n: ArrayLike<number>; k: ArrayLike<number> } | null;
  fallbackCtx: () => Ctx;
  fail: (message: string) => void;
}): Pick<ModelEditorProps, 'onParam' | 'onThickness' | 'onType' | 'onAdd' | 'onDuplicate' | 'onDelete'> {
  const run = (key: string, f: (m: MModel) => MModel) => { try { o.apply(key, f(o.getModel())); } catch (e) { o.fail((e as Error).message); } };
  const ctx = () => o.ctx() ?? o.fallbackCtx();
  const uniq = () => String(Date.now() + Math.random());
  return {
    onParam: (osc, param, patch) => run(`p:${osc}:${param}:${Object.keys(patch).join(',')}`, m => setParam(m, { osc, param }, patch)),
    onThickness: patch => run(`d:${Object.keys(patch).join(',')}`, m => setThickness(m, patch)),
    onType: (osc, type) => run(`type${uniq()}`, m => changeType(m, osc, type, ctx().emax, type === 'free' ? newOscFor(ctx(), m, 'free', null).knots : undefined)),
    onAdd: type => run(`add${uniq()}`, m => addOsc(m, newOscFor(ctx(), m, type, o.target()))),
    onDuplicate: osc => run(`dup${uniq()}`, m => duplicateOsc(m, osc)),
    onDelete: osc => run(`del${uniq()}`, m => deleteOsc(m, osc)),
  };
}
export { contextOf };

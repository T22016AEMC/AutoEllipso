/**
 * Oscillator layers of the auto-fit page (Gaussian / Lorentz / Tauc-Lorentz in the Gen-Osc form: ε∞, UV pole, IR pole and
 * any number of oscillators). They are registered under their own ids and are NOT in the model menus of the manual tab;
 * they exist so that a layer written back by the auto fit can still be evaluated by the manual-fit calculation.
 * The oscillator count is the number of parameters A1, A2, … present in the layer's table.
 */
import { genOscModel, OSC_LABEL, OSC_PARAMS, OscKind } from '../autofit/dispersion';
import { HC } from '../autofit/problem';
import type { ModelDefinition, ParameterDef } from '../types/ellipsometry';
import { dielectricToRefractiveIndex } from './base';

export const GENOSC_IDS: Record<OscKind, string> = { gaussian: 'genosc_gaussian', lorentz: 'genosc_lorentz', 'tauc-lorentz': 'genosc_tauc_lorentz' };
export const genOscKindOfId = (id: string): OscKind | null => (Object.keys(GENOSC_IDS) as OscKind[]).find(k => GENOSC_IDS[k] === id) ?? null;
const SUFFIX: Record<OscKind, string[]> = { gaussian: ['A', 'E', 'W'], lorentz: ['A', 'E', 'W'], 'tauc-lorentz': ['A', 'E', 'C', 'Eg'] };

const p = (id: string, name: string, unit: string, defaultValue: number, min: number, max: number, step: number): ParameterDef =>
  ({ id, name, symbol: id, unit, description: '', defaultValue, min, max, step, fitSupported: true, isFittingCandidate: true });

function definition(kind: OscKind): ModelDefinition {
  const tl = kind === 'tauc-lorentz';
  const parameters: ParameterDef[] = [
    p('eps_inf', 'ε∞', '', 1.5, 0.5, 5, 0.01), p('uv_amp', 'UV 極點振幅', '', 60, 0, 1000, 1), p('uv_e', 'UV 極點能量', 'eV', 11, 4, 20, 0.1), p('ir_amp', 'IR 極點振幅', '', 0.01, 0, 60, 0.01),
    p('A1', '振子 1 振幅', '', tl ? 50 : 1, 0, tl ? 1000 : 200, 0.1), p('E1', '振子 1 中心能量', 'eV', 3, 0.05, 12, 0.01),
    ...(tl ? [p('C1', '振子 1 寬度 C', 'eV', 0.4, 0.05, 8, 0.01), p('Eg1', '振子 1 Eg', 'eV', 2, 0, 12, 0.01)] : [p('W1', '振子 1 寬度', 'eV', 0.4, 0.05, 8, 0.01)]),
  ];
  const cache = new Map<number, ReturnType<typeof genOscModel>>();
  const calculate = (wavelengthNm: number, params: Record<string, number>) => {
    let count = 0;
    while (`A${count + 1}` in params) count++;
    let model = cache.get(count);
    if (!model) cache.set(count, (model = genOscModel(kind, count)));
    const x = [params.eps_inf, params.uv_amp, params.uv_e, params.ir_amp];
    for (let i = 1; i <= count; i++) for (const s of SUFFIX[kind]) x.push(params[`${s}${i}`]);
    const re = new Float64Array(1), im = new Float64Array(1);
    model.eval([HC / wavelengthNm], x, re, im);
    return dielectricToRefractiveIndex(re[0], im[0]);
  };
  return {
    id: GENOSC_IDS[kind], name: `${OSC_LABEL[kind]}（自動擬合頁的振子表）`, type: 'oscillator',
    description: `ε∞、UV 極點、IR 極點加任意個 ${OSC_LABEL[kind]} 振子（每個振子 ${OSC_PARAMS[kind]} 個參數）。振子數是表中 A1、A2… 的個數。`,
    reference: 'Gen-Osc', equation: 'ε = ε∞ + UV 極點 + IR 極點 + Σ 振子', parameters, validRange: { minWavelengthNm: 190, maxWavelengthNm: 2500 },
    version: '1.0.0', fitSupported: true, isVerified: false,
    calculateN: (w, q) => calculate(w, q).n, calculateK: (w, q) => calculate(w, q).k,
    calculateEpsilon: (w, q) => { const o = calculate(w, q); return { eps1: o.eps1!, eps2: o.eps2! }; },
    calculate,
  };
}
export const GENOSC_MODELS: ModelDefinition[] = (Object.keys(GENOSC_IDS) as OscKind[]).map(definition);

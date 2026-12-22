/**
 * Fast repeated evaluation of the forward model for one fixed list of wavelengths, used inside the fit loops.
 *
 * It computes exactly what simulatePoint() computes (same dispersion laws, same TMM kernel) but evaluates, once per fit instead of once
 * per residual call, everything that cannot change while the fit runs: the ambient and substrate n/k, the photon energies, and the ε of
 * every oscillator (and Eps_inf) that is not being fitted. Only the fitted oscillators, thickness and AOI shift are recomputed.
 */
import { Complex } from '../optics/complex';
import { solveEllipsometryTMM } from '../solver/transferMatrix';
import { epsilonToNk, HC_EV_NM, oscillatorEpsilon } from './dispersion';
import { defaultEma, defaultFilm, emaMaterialNk, filmNk } from './film';
import { ambientNk, effectiveAoiDeg, phaseNk, substrateNk, wrapDeltaSea } from './forward';
import { isFilmType, PhaseType, SemilabModel } from './types';

export class FastForward {
  private readonly wl: number[];
  private readonly amb: Complex[];
  private readonly sub: Complex[];
  private readonly fixedPhase: Complex[] | null;
  private readonly staticE1: Float64Array;
  private readonly staticE2: Float64Array;
  private readonly energy: Float64Array;
  private readonly dynamic: number[];
  private readonly epsInfFit: boolean;
  private readonly layer: { thicknessNm: number; N: Complex; name: string }[];
  private readonly filmType: PhaseType | null;
  private readonly emaNk: { a: { n: number; k: number }; b: { n: number; k: number } }[] | null;

  constructor(model: SemilabModel, wavelengthsNm: readonly number[]) {
    this.wl = [...wavelengthsNm];
    const n = this.wl.length;
    this.amb = this.wl.map(w => { const v = ambientNk(model, w); return new Complex(v.n, v.k); });
    this.sub = this.wl.map(w => { const v = substrateNk(model, w); return new Complex(v.n, v.k); });
    this.energy = Float64Array.from(this.wl, w => HC_EV_NM / w);
    this.staticE1 = new Float64Array(n); this.staticE2 = new Float64Array(n);
    this.dynamic = [];
    this.epsInfFit = model.phase.dispersion.epsInfFit;
    this.fixedPhase = null;
    this.filmType = isFilmType(model.phase.type) ? model.phase.type : null;
    this.emaNk = null;
    if (this.filmType === 'ema') {
      // constituents do not change during a fit: look them up once (errors — missing table, out of range — surface here)
      const m = model.phase.ema;
      this.emaNk = this.wl.map(w => ({ a: emaMaterialNk((m ?? defaultEma()).m1, 1, w), b: emaMaterialNk((m ?? defaultEma()).m2, 2, w) }));
    }
    if (this.filmType) {
      // film types: n/k recomputed from the work model on every evaluation (cheap next to the TMM)
    } else if (model.phase.type !== 'dispersion') {
      this.fixedPhase = this.wl.map(w => { const v = phaseNk(model, w); return new Complex(v.n, v.k); });
    } else {
      const law = model.phase.dispersion;
      law.oscillators.forEach((o, idx) => { if (Object.values(o.fit).some(Boolean)) this.dynamic.push(idx); });
      for (let i = 0; i < n; i++) {
        let e1 = this.epsInfFit ? 0 : law.epsInf, e2 = 0;
        law.oscillators.forEach((o, idx) => { if (!this.dynamic.includes(idx)) { const e = oscillatorEpsilon(o, this.energy[i]); e1 += e.e1; e2 += e.e2; } });
        this.staticE1[i] = e1; this.staticE2[i] = e2;
      }
    }
    this.layer = [{ thicknessNm: model.phase.thicknessNm, N: new Complex(1, 0), name: model.phase.description }];
  }

  /** Ψ and Δ (SEA convention) of `work`, which may differ from the construction model only in fitted parameters. */
  evaluate(work: SemilabModel, psiOut: Float64Array, deltaOut: Float64Array): void {
    const aoi = effectiveAoiDeg(work), layer = this.layer;
    layer[0].thicknessNm = work.phase.thicknessNm;
    const law = work.phase.dispersion;
    const film = this.filmType ? work.phase.film ?? defaultFilm() : null;
    for (let i = 0; i < this.wl.length; i++) {
      if (film) { const nk = filmNk(this.filmType!, film, this.wl[i], work.phase.ema, this.emaNk?.[i]); layer[0].N = new Complex(nk.n, nk.k); }
      else if (this.fixedPhase) layer[0].N = this.fixedPhase[i];
      else {
        let e1 = this.staticE1[i] + (this.epsInfFit ? law.epsInf : 0), e2 = this.staticE2[i];
        for (const idx of this.dynamic) { const e = oscillatorEpsilon(law.oscillators[idx], this.energy[i]); e1 += e.e1; e2 += e.e2; }
        const nk = epsilonToNk(e1, e2);
        layer[0].N = new Complex(nk.n, nk.k);
      }
      const r = solveEllipsometryTMM(this.amb[i], layer, this.sub[i], this.wl[i], aoi);
      psiOut[i] = r.psiDeg; deltaOut[i] = wrapDeltaSea(r.deltaDeg);
    }
  }
}

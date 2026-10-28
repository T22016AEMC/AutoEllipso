# Scientific references

## Automatic Gen-Osc reference (4.13b)

The reference stage uses ε(E)=b0+Σχj(E)+s Ep²/(Ep²−E²), with E and Ep in eV,
dimensionless dielectric functions, wavelength in vacuum nm, and the shared
hc=1239.841984 eV·nm. b0 is the single constant ε∞/ε1 offset; fitting two
independent constant offsets would be exactly redundant. The positive UV pole
lies strictly outside the measurement band (Ep ≥ 1.5 Emax). It is the zero-damping
causal limit, with positive-frequency absorption πF/(2Ep) δ(E−Ep), F=s Ep²;
its in-band ε2 is zero but its KK contribution to ε1 is retained. The new pole
helper is independently checked against finite-damping Lorentz limits and
numerical KK integration, not implemented by passing zero damping to a helper.

Gaussian, Lorentz, Tauc–Lorentz and Drude contributions delegate to the existing
analytic model implementations without copying their formulas. Gaussian uses
the Dawson transform of the odd Gaussian absorption pair; Lorentz and Drude
use their causal complex dielectric functions. Tauc–Lorentz uses G. E. Jellison
and F. A. Modine, “Parameterization of the optical functions of amorphous
materials in the interband region,” Appl. Phys. Lett. 69, 371–373 (1996),
[DOI 10.1063/1.118064](https://doi.org/10.1063/1.118064), including its 1996 erratum.
Amplitudes retain each existing kernel's convention; they are not interchangeable
across line shapes. The Drude amplitude is plasma energy in eV.
Specifically, Gaussian ε2=A[exp(−((E−E0)/σ)²)−exp(−((E+E0)/σ)²)]
and Δε1=2A/√π[D((E+E0)/σ)−D((E−E0)/σ)], D being Dawson's integral.
Lorentz χ=A E0/(E0²−E²−iΓE); Drude χ=−wp²/(E²+iΓE).
TL ε2=A E0 C(E−Eg)²/{E[(E²−E0²)²+C²E²]} above Eg, zero below;
ε1 is the linked analytic Jellison–Modine transform, including the erratum.

The [J.A. Woollam CompleteEASE brochure](https://www.jawoollam.com/download/pdfs/completeease-brochure.pdf)
describes the mixed-oscillator Gen-Osc concept. This implementation is our
independent deterministic reference workflow, not a reproduction of a proprietary
optimizer. Existing selected physical models, Expert, oxide physics and default
optical export are unchanged. BIC uses the existing splineBic likelihood rule:
known σ → χ²+p ln N; absent σ → N ln(RSS/N)+p ln N with existing residual weights.
p counts all unlocked structural parameters, including boundary parameters;
an exactly zero oscillator is removed and refitted before its parameters cease
to count. Nonconverged reference candidates are explicitly provisional.

## Crystalline silicon substrate: Si-final (4.9c-2)

C. M. Herzinger, B. Johs, W. A. McGahan, J. A. Woollam, and W. Paulson,
“Ellipsometric determination of optical constants for silicon and thermally grown
silicon dioxide via a multi-sample, multi-wavelength, multi-angle investigation,”
J. Appl. Phys. **83**, 3323–3336 (1998).
[DOI: 10.1063/1.367101](https://doi.org/10.1063/1.367101).

The user-provided external `si-final.mat` is an ASCII text table, despite its
extension: source description, `eV`, `e1e2`, then 636 rows of energy (eV), ε₁,
and ε₂ (both dimensionless). Energy descends from 6.6 to 0.2 eV.
Source SHA256: `4a9bc5d7debae3522c46cbcb50c8df0a61db33240dd1423e8254a425d47457b2`.
This provenance comes from the supplied file; the extended file range is not a
claim that every point was experimentally measured in the cited paper.

`scripts/generate-si-final.py` reads this external file without changing it and
generates `src/optics/siFinalData.ts` in ascending energy, preserving every value.
The source file is not copied into the repository or required at runtime.

`src/optics/materials.ts` interpolates ε₁ and ε₂ separately against photon energy
using PCHIP, then converts ε to n + ik using the existing dielectric conversion.
PCHIP uses Fritsch–Butland weighted harmonic slopes, zero derivatives at extrema,
and limited one-sided endpoint slopes; see the [SciPy PCHIP algorithm notes](https://docs.scipy.org/doc/scipy/reference/generated/scipy.interpolate.PchipInterpolator.html)
and Fritsch and Butland, SIAM J. Sci. Stat. Comput. **5**, 300–304 (1984),
[DOI: 10.1137/0905021](https://doi.org/10.1137/0905021).

The shared application constant hc = 1239.841984 eV·nm gives a supported vacuum
wavelength range of **187.854846060606–6199.209920 nm**, including the existing
190–1000 nm table range, 1200 nm registry limit, and 190–900 nm 4.9c-1 tests.
Range metadata follows the supplied table. Nonfinite or out-of-range requests
throw a RangeError containing the requested wavelength and supported range;
there is no endpoint clamping, extrapolation, or alternate-material fallback.

## Substrate oxide: SiO2（熔融石英）光學常數，Franta et al. (4.10a)

D. Franta, D. Nečas, I. Ohlídal, and A. Giglia, “Optical characterization of SiO2
thin films using universal dispersion model over wide spectral range,” Proc. SPIE
**9890**, 989014 (2016), [DOI: 10.1117/12.2227580](https://doi.org/10.1117/12.2227580).
Numerical data supplied by Daniel Franta, distributed as
[`SiO2/nk/Franta.yml`](https://github.com/polyanskiy/refractiveindex.info-database/blob/master/database/data/main/SiO2/nk/Franta.yml).

The source describes a 0.405 mm fused-silica plate at room temperature, combining
ellipsometry, spectrophotometry, SCHOTT Lithosil Q2 and Palik EUV information.
The **3704** rows contain wavelength in μm and dimensionless n/k, covering
**24.797–125141 nm**. SHA256 of the source file:
`89e3065c48040e9347fb8707371d5528ab45ff4e05be5fd6644658b588ce458e`.
`scripts/generate-sio2-franta.py` generates ascending-energy ε₁=n²−k² and ε₂=2nk
with hc=1239.841984 eV·nm. `oxideMaterials.ts` registers `sio2_franta_fused`
separately from the unchanged `mat_sio2` Cauchy film material; replacing a data
source requires a material registration, not a change to the solver expansion.
The Si/oxide stack's supported domain is the intersection of their data ranges.

Both Si-final and oxide use the shared ε/energy PCHIP implementation. Out-of-range
requests throw errors containing the requested wavelength and supported range.
Extremely small ε₂ secants (about 10⁻³¹⁰–10⁻³¹³ near 600 nm) can overflow the
reciprocal harmonic-slope calculation, causing the earlier SciPy warning. Only
when that denominator is nonfinite, the implementation scales by the smaller
absolute secant to evaluate the same harmonic mean. It does not alter source
values, absorption thresholds or fit tolerances. Slopes and returned ε/n/k must
be finite. Every source node and interval midpoint is checked independently;
Si-final's ordinary operation order is preserved, and 711 integer wavelengths
from 190 to 900 nm match the saved 4.9c-2 output bit for bit.

### License

The database and data file state **CC0 1.0 Universal**:

> refractiveindex.info database is in the public domain
>
> copyright and related rights waived via CC0 1.0

The database README permits copying, modification and distribution, including
commercial use. The full license is retained in
`licenses/refractiveindex-info-CC0.txt`; see the
[upstream license](https://github.com/polyanskiy/refractiveindex.info-database/blob/master/LICENSE).

### Sensitivity and approved source decision (2026-10-27)

Fixed stack: air / 100 nm Cauchy film (A=1.457, B=0.0035 μm², C=0.0001 μm⁴,
k0=0) / oxide / Si-final. Grid: 190–900 nm, 1 nm spacing, AOI 65/70/75°.
Each source uses ε/energy PCHIP; Δ differences are shortest circular differences.
All values below are degrees over 2133 wavelength/AOI pairs, without added noise.

| Oxide nm | Pair | Ψ max / RMS | Δ max / RMS |
|---:|---|---:|---:|
| 1 | Franta / Franta-300C | 0.047575 / 0.004089 | 0.166405 / 0.027165 |
| 1 | Franta / Rodríguez-de Marcos | 0.023700 / 0.003478 | 0.052280 / 0.009698 |
| 1 | Franta-300C / Rodríguez-de Marcos | 0.029792 / 0.003950 | 0.148787 / 0.018596 |
| 2 | Franta / Franta-300C | 0.097297 / 0.008452 | 0.359067 / 0.054534 |
| 2 | Franta / Rodríguez-de Marcos | 0.050803 / 0.007028 | 0.090583 / 0.019407 |
| 2 | Franta-300C / Rodríguez-de Marcos | 0.060163 / 0.007981 | 0.312022 / 0.037524 |
| 3 | Franta / Franta-300C | 0.152009 / 0.013098 | 0.572811 / 0.082211 |
| 3 | Franta / Rodríguez-de Marcos | 0.080819 / 0.010661 | 0.120325 / 0.029172 |
| 3 | Franta-300C / Rodríguez-de Marcos | 0.090545 / 0.012100 | 0.496164 / 0.056857 |

For Franta / Franta-300C in 190–210 nm, Ψ RMS at 1/2/3 nm is
0.019749/0.041056/0.063838°, and Δ RMS is 0.048335/0.106612/0.174188°.
The maximum Δ differences occur at 192/193/194 nm, respectively, all at 75°.
These maxima are not uniformly below the supplied measurement-noise scales
(Ψ≈0.1°, Δ≈0.3°); implementation stopped for explicit source selection.

The user then approved Franta fused silica: it is closest to Rodríguez-de Marcos
in this comparison, with Franta-300C farther away. The user's selection rationale
estimates an equivalent thickness difference of **about 0.02–0.07 nm**, small
relative to the 1–3 nm thickness scale; this is recorded as the selection
rationale, not a thickness inversion performed by this fixed-thickness experiment
or a universal bound. This comparison quantifies source-to-source optical-constant
differences and does not isolate density; thermally grown or native SiO2 may
differ slightly in density from fused silica, with a small effect expected for
1–3 nm layers under the approved material choice.

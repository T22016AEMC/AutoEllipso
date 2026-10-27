# Scientific references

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

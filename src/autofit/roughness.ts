/**
 * Texts and limits of the surface roughness layer and the interface layers (effective medium, ema.ts), shared by the manual page,
 * the auto page and the summary. No imports: this file can be used from anywhere.
 */
/** Above this thickness (nm) the effective-medium roughness layer is not reliable (it describes roughness far below the wavelength). */
export const ROUGH_LIMIT_NM = 40;
export const ROUGH_LIMIT_MESSAGE = 'EMA 只適合遠小於波長的粗糙度，超過約 40 nm 結果不可靠。';
export const ROUGH_AT_ZERO_MESSAGE = '數據看不出粗糙層。';
/** The auto page's roughness layer: start, range (nm). */
export const ROUGH_AUTO_START_NM = 2;
export const ROUGH_AUTO_RANGE_NM: [number, number] = [0, 50];
/** The auto page cannot add the roughness layer to this kind of result. */
export const ROUGH_UNSUPPORTED_MESSAGE = '這個模型不支援粗糙層。';
/** The two MSE are closer than this (relative): the roughness layer hardly helps. */
export const ROUGH_NO_GAIN_RATIO = 0.1;
export const ROUGH_NO_GAIN_MESSAGE = '加粗糙層後 MSE 幾乎沒有改善，數據不一定能分辨粗糙層。';

/** The fitted roughness is smaller than this (nm): the data cannot show it. */
export const ROUGH_SMALL_NM = 0.1;
/** A roughness layer that is on 0, within its own ± or under ROUGH_SMALL_NM: 「數據看不出粗糙層」 (manual and auto alike). */
export const roughUnseen = (value: number, pm?: number): boolean => value < ROUGH_SMALL_NM || (pm !== undefined && Number.isFinite(pm) && value <= pm);
/** With an oscillator model the roughness layer may be making up for a model error. */
export const ROUGH_OSC_NOTE = '振子類型或個數不合適時，粗糙層可能是在補償模型誤差，請換模型比較。';

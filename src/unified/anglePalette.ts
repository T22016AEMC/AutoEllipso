/** One colour per incidence angle, shared by the charts on the right of the auto-fit page and the result charts below it. */
export const ANGLE_COLORS = ['#0f766e', '#2563eb', '#c2410c', '#7c3aed', '#be123c', '#4d7c0f'] as const;
/** Colour by the angle itself (multiples of 5° step through the list), so the same angle has the same colour wherever it is drawn. */
export const angleColor = (aoi: number): string => ANGLE_COLORS[((Math.round(aoi / 5) % ANGLE_COLORS.length) + ANGLE_COLORS.length) % ANGLE_COLORS.length];

/** Horizontal distances are CSS pixels and velocity is pixels per millisecond. */
export function shouldTurnPage(deltaX: number, velocityX: number, width: number): boolean {
  const fast = Math.abs(velocityX) >= 0.45;
  if (fast && deltaX * velocityX < 0) return false;
  return Math.abs(deltaX) > (width > 0 ? width * 0.3 : 120) || (fast && Math.abs(deltaX) >= 24);
}

export function settleDuration(remaining: number, width: number, velocityX: number): number {
  const travel = width > 0 ? Math.min(1, Math.abs(remaining) / width) : 1;
  return Math.round(220 + travel * 40 - Math.min(1, Math.abs(velocityX)) * 80);
}

/** Asymptotic iOS-style rubber-band resistance at chapter/book edges. */
export function rubberBand(offset: number, dimension: number): number {
  const distance = Math.abs(offset);
  if (distance === 0 || dimension <= 0) return 0;
  const damped = (0.55 * distance * dimension) / (dimension + 0.55 * distance);
  return Math.sign(offset) * Math.min(damped, dimension * 0.35);
}

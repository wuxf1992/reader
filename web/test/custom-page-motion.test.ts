import { expect, it } from 'vitest';
import { rubberBand, settleDuration, shouldTurnPage } from '../src/ui/custom-page-motion.ts';

it('accepts flicks but cancels a reversal and filters micro swipes', () => {
  for (const sign of [1, -1]) {
    expect(shouldTurnPage(sign * 23, sign, 390)).toBe(false);
    expect(shouldTurnPage(sign * 24, sign * 0.45, 390)).toBe(true);
    expect(shouldTurnPage(sign * 120, 0, 390)).toBe(true);
    expect(shouldTurnPage(sign * 120, -sign, 390)).toBe(false);
    expect(shouldTurnPage(sign * 120, 0, 768)).toBe(false);
  }
});

it('limits edge resistance and settlement duration at both ends of a drag', () => {
  expect(rubberBand(0, 390)).toBe(0);
  expect(rubberBand(-200, 390)).toBe(-rubberBand(200, 390));
  expect(rubberBand(5000, 390)).toBeLessThanOrEqual(390 * 0.35);
  expect(settleDuration(0, 390, 1.5)).toBe(140);
  expect(settleDuration(-390, 390, 0)).toBe(260);
});

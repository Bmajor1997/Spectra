import { expect, it } from 'vitest';
import { FOV, fieldOfView } from './framing';

const across = (w: number, h: number) => Math.tan((fieldOfView(w, h) * Math.PI) / 360) * (w / h);

it('keeps the width in view when a panel narrows the map, and changes nothing in a wide view', () => {
  expect(fieldOfView(1500, 900)).toBe(FOV);
  expect(across(740, 850)).toBeCloseTo(across(1350, 1000));
  expect(across(600, 850)).toBeCloseTo(across(740, 850));
});

it('stays a usable angle for extreme or empty sizes', () => {
  expect(fieldOfView(0, 0)).toBe(FOV);
  expect(fieldOfView(50, 900)).toBeLessThan(120);
});

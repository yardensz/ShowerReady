import { describe, expect, it } from 'vitest';
import { approximateLocation } from './data';

describe('approximate weather location', () => {
  it('rounds a device position before it is saved or sent for weather', () => {
    expect(approximateLocation(32.81872, 34.98734)).toEqual({ latitude: 32.82, longitude: 34.99 });
    expect(() => approximateLocation(51.5, -0.1)).toThrow();
  });
});

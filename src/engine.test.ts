import { describe, expect, it } from 'vitest';
import { availableMinutes, capacityPrior, DEFAULTS, draw, evaluateHeatingPlan, initialStates, predict, shower,
  storedWh, thermalStep, WATER_WH_PER_L_C } from './engine';
import type { Tank, WeatherHour } from './engine';

const p = { ...DEFAULTS, collectorAreaM2: 0, uaWPerC: 0, pipeWaitSeconds: 0 };
const time = Date.parse('2026-06-01T10:00:00Z');
const weather: WeatherHour[] = Array.from({ length: 5 }, (_, i) => ({
  timestampUtc: new Date(time + i * 3_600_000).toISOString(), irradianceWm2: 0, ambientC: 20,
}));
const tank: Tank = { capacityL: 120, topC: 20, bottomC: 20, pipeWarmUntilMs: 0 };

describe('physical model', () => {
  it('keeps power, energy, volume and time in consistent units', () => {
    expect(2500 * (40 / 60)).toBeCloseTo(1666.667, 2);
    expect(6 * 12).toBe(72);
    expect(72 * WATER_WH_PER_L_C * 20).toBeCloseTo(1674.72, 1);
    let heated = tank, total = 0;
    for (let i = 0; i < 3; i++) {
      const result = thermalStep(heated, p, { dtMinutes: i === 2 ? 10 : 15,
        electricOn: true, irradianceWm2: 0, ambientC: 20, atMs: time });
      heated = result.tank; total += result.trace.electricWh;
    }
    expect(total).toBeCloseTo(1666.667, 1);
    expect(storedWh(heated, p.inletC) - storedWh(tank, p.inletC)).toBeCloseTo(total, 4);
  });
  it('never gains energy from cooling or night-time solar radiation', () => {
    const cooling = { ...p, uaWPerC: 5, collectorAreaM2: 2 };
    const hot = { ...tank, topC: 60, bottomC: 45 };
    const result = thermalStep(hot, cooling, { dtMinutes: 15,
      electricOn: false, irradianceWm2: 0, ambientC: 5, atMs: time });
    expect(result.trace.solarWh).toBe(0);
    expect(storedWh(result.tank, p.inletC)).toBeLessThan(storedWh(hot, p.inletC));
  });
  it('obeys the thermostat and cannot add energy without a source', () => {
    const full = { ...tank, topC: p.thermostatC, bottomC: p.thermostatC };
    const result = thermalStep(full, { ...p, collectorAreaM2: 2 }, { dtMinutes: 15,
      electricOn: true, irradianceWm2: 1000, ambientC: 20, atMs: time });
    expect(result.trace.electricWh).toBe(0);
    expect(result.trace.solarWh).toBe(0);
  });
  it('rejects warm stored energy if the top is too cool to shower', () => {
    const stratified = { ...tank, topC: 32, bottomC: 30 };
    expect(storedWh(stratified, p.inletC)).toBeGreaterThan(0);
    expect(availableMinutes(stratified, p)).toBe(0);
  });
  it('models hot draw and reuses a warm pipe for closely spaced showers', () => {
    const hot = { ...tank, topC: 60, bottomC: 50 };
    const drawn = draw(hot, 5, p.inletC);
    expect(drawn.topC).toBeLessThan(hot.topC);
    const piped = { ...p, pipeWaitSeconds: 40 };
    const first = shower(hot, piped, 5, time);
    const second = shower(first.tank, piped, 5, time + 6 * 60_000);
    const coldAgain = shower(first.tank, piped, 5, time + 60 * 60_000);
    expect(second.tank.topC).toBeGreaterThan(coldAgain.tank.topC);
  });
});

describe('forecast uncertainty and recorded events', () => {
  const base = { nowMs: time, targetMs: time + 60 * 60_000, showerCount: 1,
    showerDurationMin: 10, params: p, report: 'unknown' as const, weather,
    weatherRetrievedMs: time, events: [] };
  it('does not turn unknown initial temperature into one measured value', () => {
    expect(initialStates(p, 'unknown')).toHaveLength(4);
    const result = predict(base);
    expect(result.lowerMin).toBeLessThan(result.upperMin);
    expect(result.enough).toBeNull();
    expect(result.confidence).toBe('low');
  });
  it('does not use stale weather as a current forecast', () => {
    expect(() => predict({ ...base, weatherRetrievedMs: time - 7 * 3_600_000 })).toThrow('stale');
  });
  it('does not count an unconfirmed past planned shower as historical consumption', () => {
    const startMs = time - 30 * 60_000;
    const prior = [{ type: 'shower' as const, status: 'planned' as const,
      startUtc: new Date(startMs + 10 * 60_000).toISOString(), durationMin: 30 }];
    const withPlan = predict({ ...base, startMs, events: prior,
      weather: [{ timestampUtc: new Date(startMs).toISOString(), ambientC: 20, irradianceWm2: 0 }, ...weather] });
    const without = predict({ ...base, startMs, events: [] ,
      weather: [{ timestampUtc: new Date(startMs).toISOString(), ambientC: 20, irradianceWm2: 0 }, ...weather] });
    expect(withPlan.centralMin).toBe(without.centralMin);
  });
  it('keeps capacity suggestions separate from measured tank capacity', () => {
    expect([1,3,5,6,9].map(n => capacityPrior(n).liters)).toEqual([80,120,150,200,null]);
    const result = predict({ ...base, capacityScenariosL: [80, 120, 150] });
    expect(result.trace.scenarios).toHaveLength(12);
    expect(result.lowerMin).toBeLessThanOrEqual(result.upperMin);
  });
  it('accounts for uncertain future events and start/end windows', () => {
    const event = { type: 'shower' as const, status: 'planned' as const,
      startUtc: new Date(time + 15 * 60_000).toISOString(),
      endUtc: new Date(time + 45 * 60_000).toISOString(), durationMin: 15 };
    const result = predict({ ...base, report: 'abundant', events: [event] });
    expect(result.trace.scenarios).toHaveLength(9);
    expect(result.enough).toBeNull();
  });
  it('exposes the heating range instead of presenting the coldest unknown state as typical', () => {
    const request = { ...base, targetMs: time + 3 * 3_600_000, showerCount: 2 };
    const unknown = predict(request);
    const someHotWater = predict({ ...request, report: 'some' });
    expect(unknown.heatingRangeMin).toBeLessThan(unknown.heatingRangeMax!);
    expect(unknown.heatingRangeMax).toBe(unknown.heatingMinutes);
    expect(someHotWater.heatingMinutes).toBeLessThan(unknown.heatingMinutes!);
  });
  it('compares a shorter heating plan to the exact same scenarios without calling the fraction a probability', () => {
    const request = { ...base, targetMs: time + 3 * 3_600_000, showerCount: 2 };
    const conservative = predict(request);
    const trial = evaluateHeatingPlan(request, 60);
    const fullyCovered = evaluateHeatingPlan(request, conservative.heatingMinutes!);
    expect(trial.totalScenarios).toBe(conservative.trace.scenarios.length);
    expect(trial.sufficientScenarios).toBeLessThan(trial.totalScenarios);
    expect(fullyCovered.sufficientScenarios).toBe(fullyCovered.totalScenarios);
    const shortHorizon = evaluateHeatingPlan({ ...request, targetMs: time + 20 * 60_000 }, 60);
    expect(shortHorizon.possibleMinutes).toBe(20);
  });
  it('uses previously observed sunlight only when history is anchored before it', () => {
    const sunnyWeather = Array.from({ length: 12 }, (_, i) => ({
      timestampUtc: new Date(time - (8 - i) * 3_600_000).toISOString(),
      ambientC: 20, irradianceWm2: i > 0 && i <= 8 ? 650 : 0,
    }));
    const request = { ...base, targetMs: time + 2 * 3_600_000,
      showerCount: 2, weather: sunnyWeather,
      params: { ...p, collectorAreaM2: 2, collectorEfficiency: 0.5 } };
    const fromNow = predict(request);
    const fromMorning = predict({ ...request, startMs: time - 8 * 3_600_000 });
    expect(fromMorning.heatingMinutes).toBeLessThan(fromNow.heatingMinutes!);
  });
  it('can use the remaining minutes before the target when they are not a multiple of ten', () => {
    const request = { ...base, targetMs: time + 25 * 60_000, report: 'cold' as const,
      showerDurationMin: 3, params: { ...p, capacityL: 30 } };
    expect(evaluateHeatingPlan(request, 20).sufficientScenarios).toBeLessThan(3);
    expect(predict(request).heatingMinutes).toBe(25);
  });
  it('responds to a measured showerhead flow rate instead of treating six liters per minute as fixed', () => {
    const request = { ...base, targetMs: time + 3 * 3_600_000, showerCount: 2,
      report: 'some' as const };
    const slow = predict({ ...request, params: { ...p, showerFlowLMin: 3 } });
    const fast = predict({ ...request, params: { ...p, showerFlowLMin: 9 } });
    expect(slow.heatingMinutes).toBeLessThan(fast.heatingMinutes!);
  });
  it('replays a four-day observation and its recorded heating event without treating it as a current report', () => {
    const startMs = time - 4 * 86_400_000;
    const longWeather = Array.from({ length: 101 }, (_, i) => ({
      timestampUtc: new Date(startMs + i * 3_600_000).toISOString(), ambientC: 20, irradianceWm2: 0,
    }));
    const request = { ...base, startMs, targetMs: time + 30 * 60_000,
      report: 'cold' as const, weather: longWeather, events: [{
        type: 'electric' as const, status: 'assumed' as const,
        startUtc: new Date(time - 2 * 86_400_000).toISOString(), durationMin: 60,
      }] };
    const withHistory = predict(request);
    const withoutHistory = predict({ ...request, events: [] });
    expect(withHistory.upperMin).toBeGreaterThan(withoutHistory.upperMin);
  });
});

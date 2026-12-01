/** Deterministic, deliberately conservative two-layer thermal model. Internal energy is Wh. */
export const WATER_WH_PER_L_C = 1.163;
export const MODEL_VERSION = '0.1.5';
/** Approximate share of elapsed shower time with water flowing; self-reported survey mean ~79%. */
export const SHOWER_FLOW_TIME_SHARE = 0.80;
export type InitialReport = 'cold' | 'low' | 'some' | 'abundant' | 'unknown';
export type Confidence = 'low' | 'improving';
export interface WeatherHour {
  timestampUtc: string;
  ambientC: number;
  irradianceWm2: number;
  cloudCoverPct?: number;
}
export interface Tank {
  topC: number;
  bottomC: number;
  capacityL: number;
  pipeWarmUntilMs: number;
}
export interface Parameters {
  capacityL: number;
  inletC: number;
  ambientC: number;
  heaterW: number;
  collectorAreaM2: number;
  collectorEfficiency: number;
  uaWPerC: number;
  thermostatC: number;
  showerFlowLMin: number;
  showerTargetC: number;
  pipeWaitSeconds: number;
}
export const DEFAULTS: Parameters = {
  capacityL: 120, inletC: 19, ambientC: 21, heaterW: 2500,
  collectorAreaM2: 1.4, collectorEfficiency: 0.36, uaWPerC: 2.8,
  thermostatC: 65, showerFlowLMin: 6, showerTargetC: 39,
  pipeWaitSeconds: 25,
};
export interface ThermalInput {
  dtMinutes: number;
  electricOn: boolean;
  irradianceWm2: number;
  ambientC: number;
  atMs: number;
}
export interface EnergyTrace {
  solarWh: number;
  electricWh: number;
  lossWh: number;
  drawWh: number;
}
export interface UsageEvent {
  id?: string;
  type: 'shower' | 'electric' | 'other';
  status: 'confirmed' | 'planned' | 'assumed' | 'skipped';
  startUtc: string;
  endUtc?: string;
  durationMin: number;
}
export interface PredictionRequest {
  nowMs: number;
  startMs?: number;
  targetMs: number;
  showerCount: number;
  showerDurationMin: number;
  report: InitialReport;
  params: Parameters;
  capacityScenariosL?: number[];
  weather: WeatherHour[];
  events: UsageEvent[];
  weatherRetrievedMs: number;
}
export interface Prediction {
  lowerMin: number;
  centralMin: number;
  upperMin: number;
  requiredMin: number;
  heatingMinutes: number | null;
  heatingRangeMin: number | null;
  heatingRangeMax: number | null;
  enough: boolean | null;
  confidence: Confidence;
  reasons: string[];
  trace: { model: string; weatherRetrievedUtc: string; scenarios: number[]; parameters: Parameters };
}
export interface HeatingPlanEvaluation {
  requestedMinutes: number;
  possibleMinutes: number;
  sufficientScenarios: number;
  totalScenarios: number;
}

const finite = (x: number) => Number.isFinite(x);
const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x));

export function validateParams(p: Parameters): void {
  const values = Object.values(p);
  if (values.some(x => !finite(x)) || p.capacityL < 20 || p.capacityL > 2000 ||
      p.heaterW < 0 || p.heaterW > 10000 || p.collectorAreaM2 < 0 || p.collectorAreaM2 > 20 ||
      p.collectorEfficiency < 0 || p.collectorEfficiency > 0.85 ||
      p.uaWPerC < 0 || p.uaWPerC > 100 || p.inletC < 0 || p.inletC > 35 ||
      p.showerTargetC < 30 || p.showerTargetC > 45 || p.showerFlowLMin < 1 ||
      p.showerFlowLMin > 30 || p.thermostatC < 40 || p.thermostatC > 80 ||
      p.pipeWaitSeconds < 0 || p.pipeWaitSeconds > 600) {
    throw new RangeError('Invalid model parameters');
  }
}

export function storedWh(t: Tank, inletC: number): number {
  return (t.topC + t.bottomC - 2 * inletC) * t.capacityL / 2 * WATER_WH_PER_L_C;
}

/** Heat, loss, and buoyant redistribution. The latter conserves energy. */
export function thermalStep(t: Tank, p: Parameters, input: ThermalInput): { tank: Tank; trace: EnergyTrace } {
  validateParams(p);
  if (!(input.dtMinutes > 0 && input.dtMinutes <= 15) || !finite(input.irradianceWm2) || !finite(input.ambientC))
    throw new RangeError('Invalid time step or weather');
  const halfCapacity = t.capacityL / 2;
  const whPerLayerC = halfCapacity * WATER_WH_PER_L_C;
  const hours = input.dtMinutes / 60;
  let top = t.topC, bottom = t.bottomC;
  const lossTop = Math.max(0, p.uaWPerC / 2 * Math.max(0, top - input.ambientC) * hours);
  const lossBottom = Math.max(0, p.uaWPerC / 2 * Math.max(0, bottom - input.ambientC) * hours);
  top -= Math.min(lossTop, Math.max(0, top - p.inletC) * whPerLayerC) / whPerLayerC;
  bottom -= Math.min(lossBottom, Math.max(0, bottom - p.inletC) * whPerLayerC) / whPerLayerC;
  // Solar and the electric element heat the lower layer. Cap solar above stagnation.
  const solarWh = Math.min(Math.max(0, input.irradianceWm2) * p.collectorAreaM2 * p.collectorEfficiency * hours,
    Math.max(0, p.thermostatC - bottom) * whPerLayerC);
  bottom += solarWh / whPerLayerC;
  const electricWh = input.electricOn
    ? Math.min(p.heaterW * hours, Math.max(0, p.thermostatC - bottom) * whPerLayerC) : 0;
  bottom += electricWh / whPerLayerC;
  // If the lower layer became hotter than the upper, convection equalizes the pair.
  if (bottom > top) top = bottom = (top + bottom) / 2;
  return {
    tank: { ...t, topC: top, bottomC: bottom },
    trace: { solarWh, electricWh, lossWh: Math.min(lossTop, Math.max(0, t.topC - p.inletC) * whPerLayerC) +
      Math.min(lossBottom, Math.max(0, t.bottomC - p.inletC) * whPerLayerC), drawWh: 0 },
  };
}

/** Draw from the hot top; lower water replaces it, and cold inlet replaces lower water. */
export function draw(t: Tank, liters: number, inletC: number): Tank {
  if (!finite(liters) || liters < 0 || !finite(inletC)) throw new RangeError('Invalid draw');
  let top = t.topC, bottom = t.bottomC;
  // Substeps avoid crossing a whole layer in one operation.
  const chunks = Math.max(1, Math.ceil(liters / (t.capacityL / 40)));
  for (let n = 0; n < chunks; n++) {
    const fraction = clamp(liters / chunks / (t.capacityL / 2), 0, 1);
    const oldTop = top, oldBottom = bottom;
    top = oldTop * (1 - fraction) + oldBottom * fraction;
    bottom = oldBottom * (1 - fraction) + inletC * fraction;
  }
  return { ...t, topC: top, bottomC: bottom };
}

export function shower(t: Tank, p: Parameters, minutes: number, startMs: number): { tank: Tank; usableMin: number } {
  if (!finite(minutes) || minutes < 0 || minutes > 240) throw new RangeError('Invalid shower duration');
  let tank = { ...t }, usableMin = 0;
  const waiting = startMs < t.pipeWarmUntilMs ? 0 : p.pipeWaitSeconds / 60;
  if (waiting > 0) tank = draw(tank, waiting * p.showerFlowLMin, p.inletC);
  const ticks = Math.ceil(minutes * 4);
  for (let i = 0; i < ticks; i++) {
    const dt = Math.min(0.25, minutes - i * 0.25);
    if (tank.topC < p.showerTargetC) break;
    // Flow is total mixed water; only a fraction is drawn hot from the heater.
    const hotShare = clamp((p.showerTargetC - p.inletC) / Math.max(0.01, tank.topC - p.inletC), 0, 1);
    tank = draw(tank, p.showerFlowLMin * hotShare * dt, p.inletC);
    usableMin += dt;
  }
  tank.pipeWarmUntilMs = startMs + (minutes + 20) * 60_000;
  return { tank, usableMin };
}

export function availableMinutes(t: Tank, p: Parameters, atMs = 0): number {
  return shower(t, p, 120, atMs).usableMin;
}

/** Qualitative reports constrain scenarios, never imply a measured temperature. */
export function initialStates(p: Parameters, report: InitialReport): Tank[] {
  const c = p.inletC;
  const pairs: Record<InitialReport, [number, number][]> = {
    unknown: [[c + 1, c], [c + 12, c + 5], [c + 23, c + 10], [c + 38, c + 25]],
    cold: [[c, c], [c + 5, c + 2], [c + 12, c + 3]],
    low: [[c + 17, c + 2], [c + 22, c + 5], [c + 25, c + 10]],
    some: [[c + 21, c + 8], [c + 29, c + 14], [c + 36, c + 20]],
    abundant: [[c + 30, c + 18], [c + 39, c + 25], [c + 45, c + 31]],
  };
  return pairs[report].map(([topC, bottomC]) => ({ capacityL: p.capacityL, topC, bottomC, pipeWarmUntilMs: 0 }));
}

/** Open-Meteo irradiance represents the preceding hour's mean. */
export function weatherAt(weather: WeatherHour[], ms: number): WeatherHour | null {
  let first = 0, last = weather.length;
  while (first < last) {
    const middle = Math.floor((first + last) / 2);
    if (Date.parse(weather[middle].timestampUtc) < ms) first = middle + 1;
    else last = middle;
  }
  const next = weather[first];
  return next && Date.parse(next.timestampUtc) - ms <= 3_600_000 ? next : null;
}

function advance(t: Tank, p: Parameters, fromMs: number, untilMs: number, weather: WeatherHour[], electricOn: boolean): Tank {
  let state = t;
  for (let at = fromMs; at < untilMs;) {
    const next = Math.min(untilMs, at + 15 * 60_000);
    const w = weatherAt(weather, next);
    if (!w) throw new Error('Weather data gap');
    state = thermalStep(state, p, { dtMinutes: (next - at) / 60_000,
      electricOn, irradianceWm2: w.irradianceWm2, ambientC: w.ambientC, atMs: at }).tank;
    at = next;
  }
  return state;
}

function simulate(t: Tank, p: Parameters, r: PredictionRequest, heatMin: number, mode: 'early' | 'late' | 'absent'): Tank {
  let state = t, cursor = r.startMs ?? r.nowMs;
  const heatingFrom = Math.max(r.nowMs, r.targetMs - heatMin * 60_000);
  const events = r.events.filter(e => e.status !== 'skipped' && (mode !== 'absent' || e.status !== 'planned') && Date.parse(e.startUtc) >= cursor &&
    Date.parse(e.startUtc) < r.targetMs && (e.status !== 'planned' || Date.parse(e.startUtc) >= r.nowMs))
    .map(e => ({ ...e, effectiveMs: mode === 'late' && e.endUtc ? Date.parse(e.endUtc) : Date.parse(e.startUtc) }))
    .filter(e => finite(e.effectiveMs) && e.effectiveMs < r.targetMs)
    .sort((a, b) => a.effectiveMs - b.effectiveMs);
  for (const event of events) {
    const when = event.effectiveMs;
    const sectionEnd = Math.min(when, r.targetMs);
    if (cursor < Math.min(sectionEnd, heatingFrom)) state = advance(state, p, cursor, Math.min(sectionEnd, heatingFrom), r.weather, false);
    if (sectionEnd > heatingFrom) state = advance(state, p, Math.max(cursor, heatingFrom), sectionEnd, r.weather, true);
    cursor = sectionEnd;
    if (event.type === 'shower') state = shower(state, p, event.durationMin, when).tank;
    if (event.type === 'other') state = draw(state, event.durationMin * p.showerFlowLMin, p.inletC);
    // An electric event records a user-reported duration; it does not control the heater.
    if (event.type === 'electric') state = advance(state, p, cursor,
      Math.min(r.targetMs, cursor + event.durationMin * 60_000), r.weather, true);
    if (event.type === 'electric') cursor = Math.min(r.targetMs, cursor + event.durationMin * 60_000);
  }
  if (cursor < Math.min(r.targetMs, heatingFrom)) state = advance(state, p, cursor, Math.min(r.targetMs, heatingFrom), r.weather, false);
  if (r.targetMs > Math.max(cursor, heatingFrom)) state = advance(state, p, Math.max(cursor, heatingFrom), r.targetMs, r.weather, true);
  return state;
}

function scenariosFor(r: PredictionRequest) {
  const capacities = r.capacityScenariosL ?? [r.params.capacityL];
  if (capacities.length < 1 || capacities.length > 5) throw new RangeError('Invalid capacity scenarios');
  const modes: ('early' | 'late' | 'absent')[] = ['early'];
  if (r.events.some(e => e.endUtc)) modes.push('late');
  if (r.events.some(e => e.status === 'planned')) modes.push('absent');
  const scenarios = capacities.flatMap(capacityL => {
    const params = { ...r.params, capacityL }; validateParams(params);
    return initialStates(params, r.report).flatMap(tank => modes.map(mode => ({ tank, params, mode })));
  });
  return { capacities, modes, scenarios };
}

function scenarioSufficient(s: ReturnType<typeof scenariosFor>['scenarios'][number], r: PredictionRequest, heatingMinutes: number) {
  let state = simulate(s.tank, s.params, r, heatingMinutes, s.mode);
  for (let i = 0; i < r.showerCount; i++) {
    const result = shower(state, s.params, r.showerDurationMin,
      r.targetMs + i * r.showerDurationMin * 60_000);
    if (result.usableMin < r.showerDurationMin - 0.001) return false;
    state = result.tank;
  }
  return true;
}

/** Compare a chosen run time against the same scenarios as the conservative forecast. Scenario counts are not probabilities. */
export function evaluateHeatingPlan(r: PredictionRequest, requestedMinutes: number): HeatingPlanEvaluation {
  if (!Number.isFinite(requestedMinutes) || requestedMinutes < 0 || requestedMinutes > 240)
    throw new RangeError('Invalid planned heating duration');
  validateParams(r.params);
  const possibleMinutes = Math.min(requestedMinutes, Math.max(0, (r.targetMs - r.nowMs) / 60_000));
  const { scenarios } = scenariosFor(r);
  return { requestedMinutes, possibleMinutes,
    sufficientScenarios: scenarios.filter(s => scenarioSufficient(s, r, possibleMinutes)).length,
    totalScenarios: scenarios.length };
}

export function predict(r: PredictionRequest): Prediction {
  validateParams(r.params);
  if (!finite(r.nowMs) || !finite(r.targetMs) || r.targetMs < r.nowMs ||
      r.targetMs - r.nowMs > 72 * 3_600_000 ||
      r.targetMs - (r.startMs ?? r.nowMs) > 8 * 86_400_000 ||
      (r.startMs !== undefined && (!finite(r.startMs) || r.startMs > r.nowMs ||
        r.nowMs - r.startMs > 5 * 86_400_000)) || !Number.isInteger(r.showerCount) ||
      r.showerCount < 1 || r.showerCount > 10 || r.showerDurationMin < 0.25 || r.showerDurationMin > 90)
    throw new RangeError('Invalid prediction request');
  const ageHours = (r.nowMs - r.weatherRetrievedMs) / 3_600_000;
  if (ageHours > 6 || ageHours < -0.1) throw new Error('Weather is stale');
  const { capacities, modes, scenarios } = scenariosFor(r);
  const available = scenarios.map(({ tank, params, mode }) =>
    availableMinutes(simulate(tank, params, r, 0, mode), params, r.targetMs));
  const ordered = [...available].sort((a, b) => a - b);
  const requiredMin = r.showerCount * r.showerDurationMin;
  const uncertain = r.report === 'unknown' || capacities.length > 1 || modes.length > 1 ||
    ordered.at(-1)! - ordered[0] > requiredMin;
  const sufficient = (s: (typeof scenarios)[number], heatingMinutes: number) =>
    scenarioSufficient(s, r, heatingMinutes);
  const maxHeatingMin = Math.min(240, Math.ceil((r.targetMs - r.nowMs) / 60_000));
  const heatingGrid = Array.from({ length: Math.floor(maxHeatingMin / 10) + 1 }, (_, i) => i * 10);
  if (heatingGrid.at(-1) !== maxHeatingMin) heatingGrid.push(maxHeatingMin);
  const heatingByScenario = scenarios.map(s => {
    for (const m of heatingGrid) {
      if (sufficient(s, m)) return m;
    }
    return null;
  });
  const possibleHeating = heatingByScenario.filter((m): m is number => m !== null);
  let heatingMinutes: number | null = null;
  if (possibleHeating.length === scenarios.length) {
    for (const m of heatingGrid.filter(minutes => minutes >= Math.max(...possibleHeating))) {
      if (scenarios.every(s => sufficient(s, m))) { heatingMinutes = m; break; }
    }
  }
  const heatingRangeMin = possibleHeating.length ? Math.min(...possibleHeating) : null;
  const heatingRangeMax = heatingMinutes;
  const enough = uncertain ? null : scenarios.every(s => sufficient(s, 0));
  return {
    lowerMin: ordered[0], centralMin: ordered[Math.floor(ordered.length / 2)], upperMin: ordered.at(-1)!,
    requiredMin, heatingMinutes, heatingRangeMin, heatingRangeMax, enough, confidence: 'low',
    reasons: [uncertain ? 'מצב המים ההתחלתי אינו ידוע דיו; התחזית מציגה תרחישים.' : 'התחזית נשענת על דיווח מצב התחלתי משוער.',
      'משך החימום מחושב בתרחיש השמרני; התרמוסטט ומצב הקולט בפועל עשויים לשנות אותו.',
      'המודל אינו מדידת טמפרטורה, ולא אומת עדיין מול הדוד שלך.'],
    trace: { model: MODEL_VERSION, weatherRetrievedUtc: new Date(r.weatherRetrievedMs).toISOString(),
      scenarios: available, parameters: r.params },
  };
}

export function capacityPrior(people: number | null): { liters: number | null; label: string } {
  if (people === null || !Number.isInteger(people) || people < 1) return { liters: null, label: 'קיבולת לא ידועה' };
  if (people <= 2) return { liters: 80, label: 'הערכה בלבד לפי מספר המשתמשים' };
  if (people <= 4) return { liters: 120, label: 'הערכה בלבד לפי מספר המשתמשים' };
  if (people === 5) return { liters: 150, label: 'הערכה בלבד לפי מספר המשתמשים' };
  if (people <= 8) return { liters: 200, label: 'הערכה בלבד לפי מספר המשתמשים' };
  return { liters: null, label: 'לפחות 200 ל׳; קיבולת לא ידועה' };
}

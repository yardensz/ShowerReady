import { createClient } from '@supabase/supabase-js';
import type { InitialReport, UsageEvent } from './engine';
import type { RecurrenceRule } from './time';

const url = import.meta.env.VITE_SUPABASE_URL;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;
export const configured = Boolean(url && key);
export const db = configured ? createClient(url, key, {
  auth: { flowType: 'pkce', autoRefreshToken: true, persistSession: true,
    detectSessionInUrl: true },
}) : null;

export type City = 'haifa' | 'tel_aviv' | 'jerusalem' | 'beer_sheva' | 'eilat';
export const CITIES: Record<City, string> = {
  haifa: 'חיפה', tel_aviv: 'תל אביב', jerusalem: 'ירושלים',
  beer_sheva: 'באר שבע', eilat: 'אילת',
};
export interface Heater {
  id: string; owner_user_id: string; city: City; household_users_count: number | null;
  latitude_approx: number | null; longitude_approx: number | null;
  capacity_l: number | null; capacity_origin: 'user_known' | 'household_prior' | 'unknown';
  heater_power_w: number; collector_area_m2: number; pipe_wait_seconds: number;
  shower_flow_l_min: number;
  initial_report: InitialReport; state_observed_at: string;
  configuration_type: 'regular' | 'unknown' | 'other';
  shade: 'none' | 'partial' | 'unknown'; cleanliness: 'normal' | 'suspected' | 'unknown';
}
export interface StoredEvent {
  id: string; heater_id: string; type: UsageEvent['type']; status: UsageEvent['status'];
  window_start_utc: string; window_end_utc: string | null; duration_min: number;
  recurrence_occurrence_key: string | null;
}
export interface WeatherResponse {
  city: City; retrievedAt: string; source: string; radiationPlane: 'horizontal';
  latitudeApprox?: number; longitudeApprox?: number;
  gridLatitude?: number; gridLongitude?: number; gridElevationM?: number;
  series: { timestampUtc: string; ambientC: number; irradianceWm2: number }[];
}
export interface ApproxLocation { latitude: number; longitude: number }
export function approximateLocation(latitude: number, longitude: number): ApproxLocation {
  const lat = Math.round(latitude * 100) / 100, lon = Math.round(longitude * 100) / 100;
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 29 || lat > 34 || lon < 34 || lon > 36)
    throw new RangeError('המיקום צריך להיות בקירוב בתחומי ישראל.');
  return { latitude: lat, longitude: lon };
}
export async function fetchWeather(city: City, location?: ApproxLocation | null): Promise<WeatherResponse> {
  const approximate = location ? approximateLocation(location.latitude, location.longitude) : null;
  const cacheKey = `showerready-weather-${city}-${approximate?.latitude ?? 'city'}-${approximate?.longitude ?? 'city'}-v2`;
  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey) ?? 'null') as WeatherResponse | null;
    if (cached?.retrievedAt && Date.now() - Date.parse(cached.retrievedAt) < 10 * 60_000 && cached.series?.length)
      return cached;
  } catch { /* Browser storage may be unavailable. */ }
  let value: WeatherResponse | null = null;
  try {
    const params = new URLSearchParams({ city });
    if (approximate) { params.set('lat', String(approximate.latitude)); params.set('lon', String(approximate.longitude)); }
    const response = await fetch(`/api/weather?${params}`);
    if (response.ok && response.headers.get('content-type')?.includes('application/json')) {
      value = await response.json() as WeatherResponse;
    }
  } catch { /* Static hosting may not expose the Worker endpoint. */ }
  if (!value) {
    // Static-hosting fallback. Only a rounded approximate coordinate is sent, never a street address.
    const places: Record<City, [number, number]> = {
      haifa: [32.794, 34.989], tel_aviv: [32.085, 34.782],
      jerusalem: [31.769, 35.217], beer_sheva: [31.253, 34.791], eilat: [29.558, 34.952],
    };
    const [latitude, longitude] = approximate ? [approximate.latitude, approximate.longitude] : places[city];
    const query = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude),
      hourly: 'temperature_2m,shortwave_radiation', timezone: 'GMT', past_days: '5', forecast_days: '4' });
    let response: Response;
    try { response = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, { signal: AbortSignal.timeout(8000) }); }
    catch { throw new Error('נתוני מזג האוויר אינם זמינים כרגע.'); }
    if (!response.ok) throw new Error('נתוני מזג האוויר אינם זמינים כרגע.');
    const raw = await response.json() as {
      latitude?: number; longitude?: number; elevation?: number;
      hourly_units?: { temperature_2m?: string; shortwave_radiation?: string };
      hourly?: { time?: string[]; temperature_2m?: number[]; shortwave_radiation?: number[] };
    };
    const h = raw.hourly;
    if (!h?.time || !h.temperature_2m || !h.shortwave_radiation ||
        h.time.length !== h.temperature_2m.length || h.time.length !== h.shortwave_radiation.length ||
        raw.hourly_units?.temperature_2m !== '°C' || raw.hourly_units.shortwave_radiation !== 'W/m²')
      throw new Error('נתוני מזג האוויר אינם תקינים.');
    const series = h.time.map((t, i) => ({ timestampUtc: `${t}Z`,
      ambientC: h.temperature_2m![i], irradianceWm2: h.shortwave_radiation![i] }));
    if (series.some(row => !Number.isFinite(row.ambientC) || !Number.isFinite(row.irradianceWm2) ||
        row.irradianceWm2 < 0 || Number.isNaN(Date.parse(row.timestampUtc))))
      throw new Error('נתוני מזג האוויר אינם תקינים.');
    value = { city, latitudeApprox: approximate?.latitude, longitudeApprox: approximate?.longitude,
      gridLatitude: raw.latitude, gridLongitude: raw.longitude, gridElevationM: raw.elevation,
      retrievedAt: new Date().toISOString(), source: 'Open-Meteo',
      radiationPlane: 'horizontal', series };
  }
  if (!value.series?.length || !value.retrievedAt) throw new Error('נתוני מזג האוויר אינם תקינים.');
  try { localStorage.setItem(cacheKey, JSON.stringify(value)); } catch { /* Cache is optional. */ }
  return value;
}
export async function loadHeater(): Promise<Heater | null> {
  const { data, error } = await db!.from('heater_systems').select('*').maybeSingle();
  if (error) throw error;
  return data as Heater | null;
}
export async function loadEvents(heaterId: string): Promise<StoredEvent[]> {
  const { data, error } = await db!.from('usage_events').select('*').eq('heater_id', heaterId)
    .order('window_start_utc', { ascending: false }).limit(200);
  if (error) throw error;
  return data as StoredEvent[];
}
export async function loadRules(heaterId: string): Promise<RecurrenceRule[]> {
  const { data, error } = await db!.from('recurrence_rules').select('*').eq('heater_id', heaterId);
  if (error) throw error;
  return data as RecurrenceRule[];
}
export function asUsageEvent(row: StoredEvent): UsageEvent {
  return { id: row.id, type: row.type, status: row.status,
    startUtc: row.window_start_utc, endUtc: row.window_end_utc ?? undefined,
    durationMin: Number(row.duration_min) };
}

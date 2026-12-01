export interface Env { ASSETS: { fetch(request: Request): Promise<Response> } }
interface ExecutionContext { waitUntil(promise: Promise<unknown>): void }

export const CITIES = {
  haifa: { name: 'חיפה', latitude: 32.794, longitude: 34.989 },
  tel_aviv: { name: 'תל אביב', latitude: 32.085, longitude: 34.782 },
  jerusalem: { name: 'ירושלים', latitude: 31.769, longitude: 35.217 },
  beer_sheva: { name: 'באר שבע', latitude: 31.253, longitude: 34.791 },
  eilat: { name: 'אילת', latitude: 29.558, longitude: 34.952 },
} as const;

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json; charset=utf-8',
    'cache-control': status === 200 ? 'public, max-age=600' : 'no-store' },
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname !== '/api/weather') return env.ASSETS.fetch(request);
    if (request.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
    const city = url.searchParams.get('city');
    if (!city || !(city in CITIES)) return json({ error: 'Unknown city' }, 400);
    const place = CITIES[city as keyof typeof CITIES];
    const latText = url.searchParams.get('lat'), lonText = url.searchParams.get('lon');
    if ((latText === null) !== (lonText === null)) return json({ error: 'Incomplete location' }, 400);
    const latitude = latText === null ? place.latitude : Number(latText);
    const longitude = lonText === null ? place.longitude : Number(lonText);
    if (latText !== null && (!/^-?\d+(?:\.\d{1,2})?$/.test(latText) || !/^\d+(?:\.\d{1,2})?$/.test(lonText!) ||
      latitude < 29 || latitude > 34 || longitude < 34 || longitude > 36))
      return json({ error: 'Invalid approximate location' }, 400);
    const cacheKey = new Request(`${url.origin}/api/weather?city=${encodeURIComponent(city)}&lat=${latitude.toFixed(2)}&lon=${longitude.toFixed(2)}`);
    const cache = (caches as CacheStorage & { default: Cache }).default;
    const cached = await cache.match(cacheKey);
    if (cached) return cached;
    const query = new URLSearchParams({ latitude: String(latitude), longitude: String(longitude),
      hourly: 'temperature_2m,shortwave_radiation', timezone: 'GMT', past_days: '5', forecast_days: '4' });
    try {
      const upstream = await fetch(`https://api.open-meteo.com/v1/forecast?${query}`, {
        signal: AbortSignal.timeout(8000),
      });
      if (!upstream.ok) return json({ error: 'Weather provider unavailable' }, 502);
      const data = await upstream.json() as {
        latitude?: number; longitude?: number; elevation?: number;
        hourly?: { time?: string[]; temperature_2m?: number[]; shortwave_radiation?: number[] };
        hourly_units?: { temperature_2m?: string; shortwave_radiation?: string };
      };
      const hourly = data.hourly;
      if (data.hourly_units?.temperature_2m !== '°C' ||
          data.hourly_units.shortwave_radiation !== 'W/m²' ||
          !hourly?.time || !hourly.temperature_2m || !hourly.shortwave_radiation ||
          hourly.time.length !== hourly.temperature_2m.length ||
          hourly.time.length !== hourly.shortwave_radiation.length)
        return json({ error: 'Unexpected weather data' }, 502);
      const series = hourly.time.map((time, i) => ({
        timestampUtc: `${time}Z`, ambientC: hourly.temperature_2m![i],
        irradianceWm2: hourly.shortwave_radiation![i],
      }));
      if (series.some(w => !Number.isFinite(w.ambientC) || !Number.isFinite(w.irradianceWm2) ||
          w.irradianceWm2 < 0 || Number.isNaN(Date.parse(w.timestampUtc))))
        return json({ error: 'Invalid weather measurements' }, 502);
      const response = json({ city, latitudeApprox: latText === null ? undefined : latitude,
        longitudeApprox: lonText === null ? undefined : longitude,
        gridLatitude: data.latitude, gridLongitude: data.longitude, gridElevationM: data.elevation,
        retrievedAt: new Date().toISOString(), series,
        source: 'Open-Meteo', radiationPlane: 'horizontal',
        notice: 'קרינה אופקית אזורית; אינה מדידה ישירה של הקולט.' });
      ctx.waitUntil(cache.put(cacheKey, response.clone()));
      return response;
    } catch {
      return json({ error: 'Weather provider unavailable' }, 502);
    }
  },
};

import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';

const env = { ASSETS: { fetch: vi.fn(async () => new Response('<html>site</html>')) } };
const context = { waitUntil: vi.fn() };
afterEach(() => vi.unstubAllGlobals());

describe('Open-Meteo adapter', () => {
  it('rejects unknown cities and does not request arbitrary URLs', async () => {
    const fetch = vi.fn(); vi.stubGlobal('fetch', fetch);
    const response = await worker.fetch(new Request('https://site.example/api/weather?city=../../private'), env, context);
    expect(response.status).toBe(400);
    expect(fetch).not.toHaveBeenCalled();
  });
  it('normalizes hour-ending irradiance and caches a validated response', async () => {
    const cachePut = vi.fn(async () => {});
    vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined), put: cachePut } });
    const fetch = vi.fn(async (_url: RequestInfo | URL) => Response.json({
      latitude: 32.81, longitude: 35.02, elevation: 101,
      hourly_units: { temperature_2m: '°C', shortwave_radiation: 'W/m²' },
      hourly: { time: ['2026-06-01T12:00'], temperature_2m: [22], shortwave_radiation: [450] },
    }));
    vi.stubGlobal('fetch', fetch);
    const response = await worker.fetch(new Request('https://site.example/api/weather?city=haifa'), env, context);
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.series).toEqual([{ timestampUtc: '2026-06-01T12:00Z', ambientC: 22, irradianceWm2: 450 }]);
    expect(data.radiationPlane).toBe('horizontal');
    expect(data.gridLatitude).toBe(32.81);
    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(String(fetch.mock.calls[0][0])).toContain('past_days=5');
  });
  it('rejects mismatched units rather than interpreting energy as power', async () => {
    vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined) } });
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      hourly_units: { temperature_2m: '°C', shortwave_radiation: 'Wh/m²' },
      hourly: { time: ['2026-06-01T12:00'], temperature_2m: [22], shortwave_radiation: [450] },
    })));
    const response = await worker.fetch(new Request('https://site.example/api/weather?city=haifa'), env, context);
    expect(response.status).toBe(502);
  });
  it('uses a rounded local coordinate and rejects precise or out-of-range coordinates', async () => {
    const fetch = vi.fn(async (_url: RequestInfo | URL) => Response.json({
      hourly_units: { temperature_2m: '°C', shortwave_radiation: 'W/m²' },
      hourly: { time: ['2026-06-01T12:00'], temperature_2m: [22], shortwave_radiation: [450] },
    }));
    vi.stubGlobal('fetch', fetch);
    vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined), put: vi.fn(async () => {}) } });
    const valid = await worker.fetch(new Request('https://site.example/api/weather?city=haifa&lat=32.82&lon=35.01'), env, context);
    expect(valid.status).toBe(200);
    expect((await valid.json()).latitudeApprox).toBe(32.82);
    expect(String(fetch.mock.calls[0][0])).toContain('latitude=32.82&longitude=35.01');
    expect((await worker.fetch(new Request('https://site.example/api/weather?city=haifa&lat=32.823&lon=35.01'), env, context)).status).toBe(400);
    expect((await worker.fetch(new Request('https://site.example/api/weather?city=haifa&lat=50&lon=35'), env, context)).status).toBe(400);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

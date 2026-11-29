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
    const fetch = vi.fn(async () => Response.json({
      hourly_units: { temperature_2m: '°C', shortwave_radiation: 'W/m²' },
      hourly: { time: ['2026-06-01T12:00'], temperature_2m: [22], shortwave_radiation: [450] },
    }));
    vi.stubGlobal('fetch', fetch);
    const response = await worker.fetch(new Request('https://site.example/api/weather?city=haifa'), env, context);
    const data = await response.json();
    expect(response.status).toBe(200);
    expect(data.series).toEqual([{ timestampUtc: '2026-06-01T12:00Z', ambientC: 22, irradianceWm2: 450 }]);
    expect(data.radiationPlane).toBe('horizontal');
    expect(cachePut).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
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
});

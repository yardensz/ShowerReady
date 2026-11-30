# ShowerReady

Hebrew RTL web application estimating available hot-shower minutes and conservative electrical heating time for one private solar water heater. **An estimate, not a sensor reading or a switch controller.**

## Local setup

Requires Node 20+ and a Supabase project. The two migrations in `supabase/migrations/` are already applied to the connected `Dud_Calculator` project; apply them in order only if setting up a **different** project. Copy `.env.example` to `.env.local`; set the project's URL and **publishable** (or legacy anon) key. Do not use a secret or service-role key in Vite configuration. Enable Google in Supabase Authentication → Providers. Configure its OAuth client and callback using the instructions in [Supabase Google sign-in](https://supabase.com/docs/guides/auth/social-sign-in/auth-google). Add the local origin and eventual production origin to Supabase Auth redirect allowlist; see [redirect URL configuration](https://supabase.com/docs/guides/auth/redirect-urls).

```bash
npm install
npm test
npm run build
npm run dev
```

For local weather API, run `npx wrangler dev` in a second terminal after building; Vite proxies `/api` to port 8787. The Worker in `worker/` serves the Cloudflare deployment. The frontend also has a validated, cached Open-Meteo fallback for static hosting when `/api/weather` is unavailable. The two public `VITE_` values are in `.env.production`; configure production OAuth redirect URLs separately and never publish the service key. The `.openai/hosting.json` manifest identifies the live static Site created for this repository. Local CLI deployment into the owner's Cloudflare account requires authenticating Wrangler to that account.

For the connected Cloudflare **Workers Builds** project `showerready`, set the production branch to `main`, root directory to `/`, build command to `npm run build`, and deploy command to `npx wrangler deploy`. The tracked `.env.production` contains only the public Supabase URL and publishable key, so a clean Vite build has its browser configuration. If Cloudflare reports a build failure, inspect **Workers & Pages → showerready → Deployments → View Build History** for the actual log. GitHub Pages is a separate deployment and a repository page does not run this React application.

The `delete-account` Edge Function is deployed with JWT verification and accepts the exact Cloudflare and ChatGPT Site origins (additional comma-separated `APP_ORIGIN` origins are supported). Supabase supplies the service role key to Edge Functions; it must remain there, never in the browser. The function verifies the caller's JWT before deleting their own auth user; PostgreSQL foreign-key cascades remove that user's heater records. Test the complete deletion flow with a disposable account after Google OAuth is configured.

## Hosted URL and remaining sign-in setup

The primary Cloudflare Worker is published at https://showerready.jordengx1.workers.dev. A second static Site remains at https://showerready-yarden.curiousfoxglove5.chatgpt.site. Both use the public Supabase project URL and publishable key embedded at build time. To make sign-in work, configure Google OAuth in the Supabase project `Dud_Calculator`: enable Google under Authentication → Providers, create an OAuth client in Google Cloud, and use `https://kceqyyoznatzxxqvtwjs.supabase.co/auth/v1/callback` as Google's authorized redirect URI. In Supabase Authentication → URL Configuration, set Site URL to `https://showerready.jordengx1.workers.dev` and include both exact site origins in allowed Redirect URLs. The dashboard OAuth configuration has not been verified by an interactive sign-in. After changing settings, sign in through the live site and test a personal heater entry; RLS was separately tested with two transaction-only users.

## Current behavior and limitations

- A deterministic two-layer energy model covers heating, solar gain, cooling, showers, and approximate pipe waiting. It searches heating intervals on a ten-minute grid. Parameters live in `src/engine.ts` and are **heuristics pending field validation**, especially collector efficiency, losses, flow, inlet temperature, and thermostat setting. They are not derived from household measurements.
- The weather API uses Open-Meteo hourly ambient temperature and **horizontal** shortwave radiation. This is an approximate solar input for a tilted collector, with no verified Israeli collector calibration. It does not imply an exact temperature of the water. Responses are cached at the edge for 10 minutes. Forecasts older than six hours are rejected.
- Unknown initial state is an ensemble of plausible temperatures; weather alone cannot recover shower use that was never reported. Feedback and calibration are saved for later analysis; **they currently do not automatically adjust model parameters**. A single qualitative response cannot identify capacity or efficiency.
- The shower-duration field defaults to minutes with water actually flowing. If the user enters the entire elapsed shower instead, an explicit option uses an approximate 80% flow-time assumption, rounded from a self-reported 79.3% mean (87 shower-habit respondents in a 100-person survey; high individual variation): https://noah.nrw/ubbihs/download/pdf/5138152, section 8.5. Do not apply that option to a duration already adjusted for pauses. There is no fixed percentage or minute-based heating safety factor: the displayed conservative duration covers every modeled initial state. The forecast form accepts an ad hoc qualitative water-state report, without changing the stored profile, to narrow this range. Neither the states nor their probabilities have been calibrated against the user's heater.
- After a forecast, a user can compare a proposed electric heating duration (60 minutes by default) with the same modeled scenarios. The count of scenarios where all showers are sufficient is explicitly not a probability or a calibrated success rate. If the requested duration exceeds the time until the target, the comparison caps it to the time actually available.
- A known capacity takes precedence over a household-size prior: 1–2 → 80 L, 3–4 → 120 L, 5 → 150 L, 6–8 → 200 L, 9+ unknown at least 200 L. These are purchasing heuristics, not measured installed capacities. Without a known capacity the calculation spans several possible tank sizes, which remain heuristic.
- Only a limited city list is available. Recurring shower rules are projected virtually; time windows are sampled at their start/end and planned events also have an absent scenario. A virtual occurrence cannot yet be edited or skipped independently. Verified error calibration, tested account deletion, model rollback, and richer multi-event window combinations require further work before the complete MVP acceptance checklist is met. Spring-forward gaps are moved to the next available minute; fall-back times choose the earlier occurrence.
- Supabase tables use owner-scoped RLS. The migrations were applied to the connected `Dud_Calculator` project on 2026-11-29, and `supabase/tests/rls.sql` passed against two transaction-only test users; the transaction was rolled back and no fixture rows remained. The security advisor reported no findings. Google OAuth and the browser's actual sign-in/data flow have **not** been tested against this project. The published site is public; test sign-in and personal data flows before relying on it.

## Model provenance

Units: W power, Wh energy, L volume, minutes UI, °C internal. Water heat capacity ~1.163 Wh/(L·°C). `2500 W × 40 min = 1666.7 Wh`, provided the element stays energized. Solar radiation API reports a preceding-hour mean in W/m²; integration multiplies by hours. All numeric defaults in `src/engine.ts` require measured validation and user corrections. Do not treat the prior state scenarios as measured temperatures.

Provider and deployment references: [Open-Meteo forecast documentation](https://open-meteo.com/en/docs), [Cloudflare Static Assets](https://developers.cloudflare.com/workers/static-assets/), [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security).

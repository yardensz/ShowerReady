import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { User } from '@supabase/supabase-js';
import { capacityPrior, DEFAULTS, evaluateHeatingPlan, MODEL_VERSION, predict, SHOWER_FLOW_TIME_SHARE } from './engine';
import type { InitialReport, Prediction, PredictionRequest } from './engine';
import { approximateLocation, asUsageEvent, CITIES, configured, db, fetchWeather, loadEvents, loadHeater, loadRules } from './data';
import type { City, Heater, StoredEvent, WeatherResponse } from './data';
import { expandRecurrences, israelInputTime, israelTimeToUtc } from './time';
import type { RecurrenceRule } from './time';
import { buildHistory, newHistoryDay, recentLocalDates } from './history';
import type { HistoryDay } from './history';
import './style.css';

type Tab = 'forecast' | 'events' | 'feedback' | 'settings';
const labels: Record<InitialReport, string> = {
  cold: 'אין כרגע מים חמים שימושיים', low: 'מעט מים חמים',
  some: 'יש מים חמים בכמות בינונית', abundant: 'נראה שיש הרבה מים חמים', unknown: 'לא יודע / לא בדקתי',
};
const feedbackLabels = {
  cold_at_start: 'קרים כבר בהתחלה', ran_out_midway: 'נגמרו באמצע',
  almost_enough: 'כמעט הספיקו', enough: 'הספיקו כמו שרציתי',
  lots_left: 'נשארו הרבה מים חמים',
} as const;
type FeedbackCategory = keyof typeof feedbackLabels;
const localTime = (d: Date) => new Intl.DateTimeFormat('he-IL', {
  timeZone: 'Asia/Jerusalem', day: '2-digit', month: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
}).format(d);
function errorText(error: unknown) { return error instanceof Error ? error.message : 'אירעה שגיאה. נסו שוב.'; }
function Button({ children, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button {...props}>{children}</button>;
}
function parseOptionalLocation(lat: string, lon: string) {
  if (!lat && !lon) return null;
  if (!lat || !lon) throw new Error('יש להזין גם קו רוחב וגם קו אורך, או להשאיר את שניהם ריקים.');
  return approximateLocation(Number(lat), Number(lon));
}
function LocationFields({ lat, lon, onLat, onLon }: {
  lat: string; lon: string; onLat: (value: string) => void; onLon: (value: string) => void;
}) {
  const [error, setError] = useState('');
  return <fieldset><legend>מיקום מקורב (אופציונלי)</legend>
    <p className="hint">אפשר להישאר עם מרכז העיר, או לשמור נקודה מעוגלת לכ־0.01 מעלות (בערך קילומטר). תחזית מזג האוויר עדיין אזורית ולא מדידה על הגג.</p>
    <div className="form-row">
      <label>קו רוחב<input type="number" step="0.01" min="29" max="34" value={lat} onChange={e => onLat(e.target.value)} placeholder="32.79" /></label>
      <label>קו אורך<input type="number" step="0.01" min="34" max="36" value={lon} onChange={e => onLon(e.target.value)} placeholder="34.99" /></label>
    </div>
    <Button type="button" onClick={() => {
      setError('');
      if (!navigator.geolocation) { setError('המכשיר אינו מאפשר קבלת מיקום. אפשר להזין קואורדינטות ידנית.'); return; }
      navigator.geolocation.getCurrentPosition(position => {
        try {
          const loc = approximateLocation(position.coords.latitude, position.coords.longitude);
          onLat(String(loc.latitude)); onLon(String(loc.longitude));
        } catch (e) { setError(errorText(e)); }
      }, () => setError('לא התקבל מיקום מהמכשיר. אפשר להזין קואורדינטות ידנית.'),
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 600000 });
    }}>השתמש במיקום מקורב מהמכשיר</Button>
    {error && <p role="status">{error}</p>}
  </fieldset>;
}
function RecentHistoryFields({ days, onChange }: { days: HistoryDay[]; onChange: (days: HistoryDay[]) => void }) {
  const setDay = (date: string, update: Partial<HistoryDay>) =>
    onChange(days.map(day => day.date === date ? { ...day, ...update } : day));
  return <fieldset className="recent-history"><legend>ימים אחרונים (אופציונלי)</legend>
    <p className="hint">אפשר להוסיף עד ארבעה ימים. שדות שאינך זוכר נשארים ריקים. רק דיווח על מצב המים בשעה ידועה יכול לשמש נקודת התחלה לחיזוי; מקלחות וחימום מאז ישפרו אותו אם דווחו כולם.</p>
    <label>כמה ימים להזין?<select value={days.length} onChange={e => {
      onChange(recentLocalDates(Number(e.target.value)).map(date => days.find(day => day.date === date) ?? newHistoryDay(date)));
    }}>{[0,1,2,3,4].map(value => <option key={value} value={value}>{value === 0 ? 'ללא היסטוריה' : `${value} ימים`}</option>)}</select></label>
    {days.map(day => <div className="history-day" key={day.date}>
      <h3>{new Intl.DateTimeFormat('he-IL', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' }).format(new Date(`${day.date}T12:00:00Z`))}</h3>
      <div className="form-row"><label>מספר מקלחות<select value={day.showers} onChange={e => setDay(day.date, { showers: e.target.value })}>
        <option value="">לא זוכר</option>{[0,1,2,3,4].map(n => <option key={n} value={n}>{n}</option>)}
      </select></label>
      {Number(day.showers) > 0 && <label>שעת המקלחת הראשונה בערך<input type="time" value={day.showerTime} onChange={e => setDay(day.date, { showerTime: e.target.value })} /></label>}</div>
      {Number(day.showers) > 0 && <label>דקות זרימת מים לכל מקלחת (הערכה)<input type="number" min="1" max="90" value={day.showerMinutes} onChange={e => setDay(day.date, { showerMinutes: e.target.value })} /></label>}
      <div className="form-row"><label>דקות חימום חשמלי באותו יום<input type="number" min="0" max="240" placeholder="לא זוכר" value={day.heatingMinutes} onChange={e => setDay(day.date, { heatingMinutes: e.target.value })} /></label>
      {Number(day.heatingMinutes) > 0 && <label>תחילת החימום בערך<input type="time" value={day.heatingTime} onChange={e => setDay(day.date, { heatingTime: e.target.value })} /></label>}</div>
      <div className="form-row"><label>ידוע מה היה מצב המים בשעה מסוימת?<select value={day.waterReport} onChange={e => setDay(day.date, { waterReport: e.target.value as InitialReport })}>
        {Object.entries(labels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></label>
      {day.waterReport !== 'unknown' && <label>שעת הדיווח בערך<input type="time" value={day.reportTime} onChange={e => setDay(day.date, { reportTime: e.target.value })} /></label>}</div>
    </div>)}
  </fieldset>;
}

async function saveRecentHistory(heater: Pick<Heater, 'id' | 'initial_report' | 'state_observed_at'>, days: HistoryDay[]) {
  const { events, observations } = buildHistory(days);
  for (const day of days) {
    const prefix = `history:${day.date}:`;
    const wanted = events.filter(event => event.recurrence_occurrence_key.startsWith(prefix));
    const { data: existing, error: readError } = await db!.from('usage_events')
      .select('id,recurrence_occurrence_key,status').eq('heater_id', heater.id).eq('source', 'import')
      .like('recurrence_occurrence_key', `${prefix}%`);
    if (readError) throw readError;
    const wantedKeys = new Set(wanted.map(event => event.recurrence_occurrence_key));
    if ((existing ?? []).some(event => event.status !== 'skipped' && !wantedKeys.has(event.recurrence_occurrence_key)))
      throw new Error(`קיימים כבר אירועים מיובאים בתאריך ${day.date}. אפשר לבטל את המיותרים ברשימת האירועים לפני יבוא מחדש.`);
    const cancelledKeys = new Set((existing ?? []).filter(event => event.status === 'skipped').map(event => event.recurrence_occurrence_key));
    const toSave = wanted.filter(event => !cancelledKeys.has(event.recurrence_occurrence_key));
    if (toSave.length) {
      const { error } = await db!.from('usage_events').upsert(toSave.map(event => ({ ...event, heater_id: heater.id })),
        { onConflict: 'heater_id,recurrence_occurrence_key' });
      if (error) throw error;
    }
  }
  for (const observation of observations) {
    const { data: existing, error: readError } = await db!.from('initial_state_observations')
      .select('id').eq('heater_id', heater.id).eq('observed_at', observation.observed_at).limit(1);
    if (readError) throw readError;
    const query = existing?.length ? db!.from('initial_state_observations').update({ report: observation.report }).eq('id', existing[0].id) :
      db!.from('initial_state_observations').insert({ heater_id: heater.id, ...observation });
    const { error } = await query;
    if (error) throw error;
  }
  const latest = observations.sort((a,b) => Date.parse(b.observed_at) - Date.parse(a.observed_at))[0];
  if (latest && (heater.initial_report === 'unknown' || Date.parse(latest.observed_at) > Date.parse(heater.state_observed_at))) {
    const { error } = await db!.from('heater_systems').update({ initial_report: latest.report,
      state_observed_at: latest.observed_at }).eq('id', heater.id);
    if (error) throw error;
  }
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [heater, setHeater] = useState<Heater | null>(null);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [rules, setRules] = useState<RecurrenceRule[]>([]);
  const [tab, setTab] = useState<Tab>('forecast');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!db) { setReady(true); return; }
    void db.auth.getSession().then(async ({ data, error }) => {
      if (error) setMessage(errorText(error));
      if (data.session) {
        const verified = await db!.auth.getUser();
        if (verified.error) setMessage(errorText(verified.error));
        setUser(verified.data.user);
      } else setUser(null);
      setReady(true);
    }).catch(e => { setMessage(errorText(e)); setReady(true); });
    const { data } = db.auth.onAuthStateChange((_event, session) => setUser(session?.user ?? null));
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    if (!user) { setHeater(null); setEvents([]); setRules([]); return; }
    let live = true;
    void loadHeater().then(async h => {
      if (!live) return;
      setHeater(h);
      if (h) { setEvents(await loadEvents(h.id)); setRules(await loadRules(h.id)); }
    }).catch(e => live && setMessage(errorText(e)));
    return () => { live = false; };
  }, [user]);
  async function refresh() {
    const h = await loadHeater(); setHeater(h);
    if (h) { setEvents(await loadEvents(h.id)); setRules(await loadRules(h.id)); }
  }
  async function action(work: () => Promise<void>, success = 'נשמר בהצלחה.') {
    setBusy(true); setMessage('');
    try { await work(); setMessage(success); }
    catch (e) { setMessage(errorText(e)); }
    finally { setBusy(false); }
  }
  return <div className="shell">
    <header className="topbar"><div className="brand"><span className="brand-mark">◒</span>
      <span>ShowerReady<small>מתכננים מקלחת, בלי לנחש</small></span></div>
      {user && <Button className="text-button" onClick={() => void db!.auth.signOut()}>יציאה מהחשבון</Button>}
    </header>
    <main>
      {message && <div role="status" className="notice">{message}</div>}
      {!ready ? <p>טוענים…</p> : !configured ? <section className="card">
        <h1>נדרשת הגדרת Supabase</h1><p>הקוד מוכן להרצה. כדי להשתמש בחשבון פרטי, הגדירו את משתני הסביבה והפעילו את המיגרציה לפי README.</p>
      </section> : !user ? <section className="hero">
        <span className="eyebrow">מקלחת חמה, בתזמון טוב</span>
        <h1>כמה זמן מקלחת חמה צפוי להיות לך?</h1>
        <p>ShowerReady משלב מזג אוויר, נתוני הדוד והדיווחים שלך כדי להעריך כמה זמן יספיקו המים ומתי כדאי להפעיל את החימום.</p>
        <Button className="primary" onClick={() => void action(async () => {
          const { error } = await db!.auth.signInWithOAuth({ provider: 'google',
            options: { redirectTo: window.location.origin } }); if (error) throw error;
        }, '')}>כניסה עם Google</Button>
        <p className="muted">ההערכה אינה מדידה של הדוד. דיווחים שלך ישפרו את ההבנה לאורך זמן.</p>
      </section> : !heater ? <Onboarding userId={user.id} busy={busy} save={async (value, days) =>
        action(async () => {
          const { data, error } = await db!.from('heater_systems').insert(value)
            .select('id,initial_report,state_observed_at').single();
          if (error) throw error;
          try { await saveRecentHistory(data, days); } finally { await refresh(); }
        }, '')} /> : <>
        <nav className="tabs" aria-label="ניווט ראשי">
          {([['forecast','תחזית'],['events','אירועים'],['feedback','פידבק וכיול'],['settings','הגדרות']] as const)
            .map(([id, text]) => <Button key={id} className={tab === id ? 'selected' : ''} aria-current={tab === id ? 'page' : undefined}
              onClick={() => setTab(id)}>{text}</Button>)}
        </nav>
        {tab === 'forecast' && <Forecast heater={heater} events={events} rules={rules} busy={busy} action={action}
          openSettings={() => setTab('settings')} />}
        {tab === 'events' && <Events heater={heater} events={events} rules={rules} busy={busy} action={action} refresh={refresh} />}
        {tab === 'feedback' && <Feedback heater={heater} busy={busy} action={action} />}
        {tab === 'settings' && <Settings heater={heater} busy={busy} action={action} refresh={refresh} />}
      </>}
    </main><footer>ShowerReady · הערכה בלבד, ללא שליטה במפסק · מזג אוויר: Open-Meteo</footer>
  </div>;
}

function Onboarding({ userId, busy, save }: { userId: string; busy: boolean;
  save: (value: object, days: HistoryDay[]) => Promise<void> }) {
  const [city, setCity] = useState<City>('haifa');
  const [people, setPeople] = useState('');
  const [capacity, setCapacity] = useState('');
  const [report, setReport] = useState<InitialReport>('unknown');
  const [lat, setLat] = useState('');
  const [lon, setLon] = useState('');
  const [days, setDays] = useState<HistoryDay[]>([]);
  const [locationError, setLocationError] = useState('');
  const prior = capacityPrior(people ? Number(people) : null);
  return <section className="card narrow"><span className="eyebrow">מתחילים</span><h1>נכיר את הדוד שלך</h1>
    <p>אפשר להתחיל גם כשלא יודעים את גודל הדוד. הצעה לפי מספר אנשים היא ניחוש לגבי גודל הדוד שהותקן, ולא מדידה או תחזית צריכה.</p>
    <form onSubmit={e => { e.preventDefault(); let location;
      try { location = parseOptionalLocation(lat, lon); setLocationError(''); }
      catch (error) { setLocationError(errorText(error)); return; }
      void save({ owner_user_id: userId, city,
      latitude_approx: location?.latitude ?? null, longitude_approx: location?.longitude ?? null,
      household_users_count: people ? Number(people) : null,
      capacity_l: capacity ? Number(capacity) : prior.liters,
      capacity_origin: capacity ? 'user_known' : prior.liters ? 'household_prior' : 'unknown',
      initial_report: report, state_observed_at: new Date().toISOString() }, days); }}>
      <label>יישוב מקורב<select value={city} onChange={e => setCity(e.target.value as City)}>
        {Object.entries(CITIES).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
      </select></label>
      <LocationFields lat={lat} lon={lon} onLat={setLat} onLon={setLon} />
      {locationError && <p role="alert">{locationError}</p>}
      <label>כמה אנשים משתמשים בדרך כלל במים חמים בבית? (אופציונלי)
        <input type="number" min="1" max="30" value={people} onChange={e => setPeople(e.target.value)} /></label>
      <label>נפח הדוד בליטרים, אם ידוע (אופציונלי)
        <input type="number" min="20" max="2000" value={capacity} onChange={e => setCapacity(e.target.value)} list="capacities" />
        <datalist id="capacities">{[30,45,60,80,120,150,200].map(v => <option value={v} key={v} />)}</datalist>
      </label>
      {!capacity && <p className="hint">{prior.liters ? `נשתמש זמנית בהערכה של ${prior.liters} ליטר.` : 'נחשב לפי כמה תרחישי נפח; רמת הוודאות תהיה נמוכה.'}</p>}
      <label>מה מצב המים החמים כרגע? (אופציונלי)
        <select value={report} onChange={e => setReport(e.target.value as InitialReport)}>
          {Object.entries(labels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
      <RecentHistoryFields days={days} onChange={setDays} />
      <Button type="submit" className="primary" disabled={busy}>שמירה והמשך</Button>
    </form></section>;
}

function HeatingPlanCheck({ request }: { request: PredictionRequest }) {
  const [minutes, setMinutes] = useState('60');
  const value = Number(minutes);
  const valid = minutes.trim() !== '' && Number.isFinite(value) && value >= 0 && value <= 240;
  const plan = valid ? evaluateHeatingPlan(request, value) : null;
  return <div className="plan-check">
    <label>בדיקת זמן חימום שאתה שוקל (בדקות)
      <input type="number" min="0" max="240" step="10" value={minutes}
        onChange={e => setMinutes(e.target.value)} /></label>
    {plan && <p>חימום של כ־{Math.round(plan.possibleMinutes)} דקות עד לשעת היעד יספיק ל־{request.showerCount} המקלחות שהגדרת ב־{plan.sufficientScenarios} מתוך {plan.totalScenarios} תרחישים.
      {plan.possibleMinutes < plan.requestedMinutes - 1 && ' נותר פחות זמן עד שעת היעד מכפי שבחרת.'}
      {' '}התרחישים אינם בעלי הסתברות ידועה; היחס אינו אחוזי הצלחה.</p>}
  </div>;
}

function Forecast({ heater, events, rules, busy, action, openSettings }: { heater: Heater; events: StoredEvent[];
  rules: RecurrenceRule[]; busy: boolean; openSettings: () => void;
  action: (work: () => Promise<void>, success?: string) => Promise<void> }) {
  const [target, setTarget] = useState(israelInputTime(new Date(Date.now() + 60 * 60_000)));
  const [count, setCount] = useState(1);
  const [duration, setDuration] = useState(10);
  const [includesPauses, setIncludesPauses] = useState(false);
  const [reportOverride, setReportOverride] = useState<InitialReport | 'saved'>('saved');
  const [historyDaysToUse, setHistoryDaysToUse] = useState(0);
  const [completeHistory, setCompleteHistory] = useState(false);
  const [completeSinceReport, setCompleteSinceReport] = useState(false);
  const [result, setResult] = useState<Prediction | null>(null);
  const [forecastRequest, setForecastRequest] = useState<PredictionRequest | null>(null);
  const [resultTargetMs, setResultTargetMs] = useState<number | null>(null);
  const [weather, setWeather] = useState<WeatherResponse | null>(null);
  return <section className="grid"><div className="card">
    <span className="eyebrow">תכנון מקלחת</span><h1>מתי צריך מים חמים?</h1>
    <p>בחר את שעת היעד וכמה זמן תרצה להתקלח. ההמלצה תשקלל את מה שדיווחת ואת תחזית השמש.</p>
    <form onSubmit={e => { e.preventDefault(); void action(async () => {
      setResult(null);
      if (heater.configuration_type === 'other') throw new Error('המודל אינו תומך בתצורת דוד זו.');
      const weather = await fetchWeather(heater.city, heater.latitude_approx !== null && heater.longitude_approx !== null ?
        { latitude: Number(heater.latitude_approx), longitude: Number(heater.longitude_approx) } : null); setWeather(weather);
      const nowMs = Date.now();
      const targetMs = Date.parse(israelTimeToUtc(target));
      const effectiveDurationMin = includesPauses ? duration * SHOWER_FLOW_TIME_SHARE : duration;
      const observedMs = Date.parse(heater.state_observed_at);
      const reportAge = nowMs - observedMs;
      const hasStoredReport = heater.initial_report !== 'unknown' && reportAge >= 0 && reportAge < 5 * 86_400_000;
      const useSavedReport = reportOverride === 'saved';
      const useStoredReport = useSavedReport && hasStoredReport && (reportAge < 20 * 60_000 || completeSinceReport);
      const report = useSavedReport ? (useStoredReport ? heater.initial_report : 'unknown') : reportOverride;
      const useHistory = completeHistory && historyDaysToUse > 0 && report === 'unknown' &&
        (reportOverride === 'unknown' || !hasStoredReport);
      const firstDate = historyDaysToUse > 1 ? recentLocalDates(historyDaysToUse - 1, new Date(nowMs)).at(-1)! :
        israelInputTime(new Date(nowMs)).slice(0, 10);
      const midnightLocal = `${firstDate}T00:00`;
      const startMs = useStoredReport ? observedMs :
        useHistory ? Date.parse(israelTimeToUtc(midnightLocal)) : nowMs;
      const p = { ...DEFAULTS, capacityL: Number(heater.capacity_l ?? 120),
        heaterW: Number(heater.heater_power_w), collectorAreaM2: Number(heater.collector_area_m2),
        pipeWaitSeconds: Number(heater.pipe_wait_seconds),
        showerFlowLMin: Number(heater.shower_flow_l_min ?? DEFAULTS.showerFlowLMin) };
      const capacityScenariosL = heater.capacity_l ?
        (heater.capacity_origin === 'user_known' ? undefined :
          [Math.max(30, Number(heater.capacity_l) * .7), Number(heater.capacity_l), Number(heater.capacity_l) * 1.3]) :
        (heater.household_users_count && heater.household_users_count >= 9 ? [200, 250, 300] : [80, 120, 150]);
      const recurring = expandRecurrences(rules, nowMs, targetMs,
        new Set(events.map(e => e.recurrence_occurrence_key).filter((key): key is string => Boolean(key))));
      const request: PredictionRequest = { nowMs, startMs,
        targetMs, showerCount: count, showerDurationMin: effectiveDurationMin,
        report, params: p, capacityScenariosL,
        weather: weather.series, weatherRetrievedMs: Date.parse(weather.retrievedAt),
        events: [...events.map(asUsageEvent), ...recurring] };
      const prediction = predict(request);
      if (!heater.capacity_l || heater.capacity_origin !== 'user_known' || heater.shade !== 'none' ||
          heater.cleanliness !== 'normal') prediction.reasons.push('חלק מנתוני הדוד והקולט משוערים או לא ידועים.');
      const { error } = await db!.from('predictions').insert({ heater_id: heater.id,
        target_at: new Date(targetMs).toISOString(),
        input_snapshot: { createdAt: new Date(nowMs).toISOString(), count, duration,
          effectiveDurationMin, includesPauses, flowTimeShare: SHOWER_FLOW_TIME_SHARE,
          city: heater.city, latitudeApprox: heater.latitude_approx, longitudeApprox: heater.longitude_approx,
          report, reportOverride,
          completeHistory: useHistory, completeSinceReport: useStoredReport && completeSinceReport,
          historyStartAt: useHistory ? new Date(startMs).toISOString() : null,
          observationAt: useStoredReport ? heater.state_observed_at :
            report !== 'unknown' ? new Date(nowMs).toISOString() : null,
          weather, params: p, capacityScenariosL,
          events: [...events.map(asUsageEvent), ...recurring] },
        output_snapshot: prediction, model_version: MODEL_VERSION });
      if (error) throw error;
      setResultTargetMs(targetMs);
      setForecastRequest(request);
      setResult(prediction);
    }, 'התחזית נשמרה בחשבון שלך.'); }}>
      <label>שעת יעד<input type="datetime-local" required value={target} onChange={e => { setTarget(e.target.value); setResult(null); }} /></label>
      <div className="form-row"><label>מספר מקלחות<input type="number" min="1" max="10" required value={count}
        onChange={e => { setCount(Number(e.target.value)); setResult(null); }} /></label>
      <label>{includesPauses ? 'משך כולל בדקות לכל מקלחת' : 'דקות של זרימת מים לכל מקלחת'}<input type="number"
        min={includesPauses ? '2' : '1'} max="90" required value={duration}
        onChange={e => { setDuration(Number(e.target.value)); setResult(null); }} /></label></div>
      <label className="choice"><input type="checkbox" checked={includesPauses}
        onChange={e => { setIncludesPauses(e.target.checked); setResult(null); }} />הזנתי משך כולל הפסקות במים — הערך 80% זמן זרימה</label>
      <p className="hint">80% הוא אומדן ממוצע מדיווח עצמי, לא מדידה שלך. אם כבר הורדת את ההפסקות, השאר ללא סימון.</p>
      <label>מה מצב המים החמים עכשיו? (אופציונלי)
        <select value={reportOverride} onChange={e => { setReportOverride(e.target.value as InitialReport | 'saved'); setResult(null); }}>
          <option value="saved">לפי הדיווח השמור (אם הוא עדכני)</option>
          {Object.entries(labels).map(([key, label]) => <option value={key} key={key}>{label}</option>)}
        </select></label>
      {reportOverride === 'saved' && heater.initial_report !== 'unknown' &&
        Date.now() - Date.parse(heater.state_observed_at) >= 20 * 60_000 &&
        Date.now() - Date.parse(heater.state_observed_at) < 5 * 86_400_000 && <>
        <label className="choice"><input type="checkbox" checked={completeSinceReport}
          onChange={e => { setCompleteSinceReport(e.target.checked); setResult(null); }} />כל השימושים במים חמים מאז הדיווח ב־{localTime(new Date(heater.state_observed_at))} רשומים ב״אירועים״ (או שלא היו)</label>
        <p className="hint">רק אם זה נכון נוכל להתחיל את החישוב מהדיווח הישן ולשקלל את מזג האוויר שעבר מאז.</p>
      </>}
      {(reportOverride === 'unknown' || (reportOverride === 'saved' &&
        (heater.initial_report === 'unknown' || Date.now() - Date.parse(heater.state_observed_at) >= 5 * 86_400_000))) && <>
        <label>כמה ימים אחורה להשתמש באירועים ובשמש? (אופציונלי)
          <select value={historyDaysToUse} onChange={e => { setHistoryDaysToUse(Number(e.target.value)); setResult(null); }}>
            <option value={0}>רק מעכשיו</option>
            {[1,2,3,4,5].map(n => <option key={n} value={n}>{n === 1 ? 'מהבוקר' : `${n} ימים כולל היום`}</option>)}
          </select></label>
        {historyDaysToUse > 0 && <label className="choice"><input type="checkbox" checked={completeHistory}
          onChange={e => { setCompleteHistory(e.target.checked); setResult(null); }} />כל השימושים במים חמים בתקופה שנבחרה רשומים ב״אירועים״ (או שלא היה שימוש)</label>}
        <p className="hint">נשתמש בשמש ובהיסטוריה רק אם כל השימושים מאז תחילת התקופה ידועים. אם חסרות מקלחות או שאינך בטוח, השאר ללא סימון.</p>
      </>}
      <Button className="primary" disabled={busy}>חשב תחזית</Button>
    </form></div>
    <div className="card outcome" aria-live="polite"><span className="eyebrow">ההערכה שלך</span>
      {result ? <><h2>צפויות להספיק לכ־{Math.round(result.centralMin)} דקות</h2>
        <p>טווח תרחישים: {Math.round(result.lowerMin)}–{Math.round(result.upperMin)} דקות. היעד שלך: {result.requiredMin} דקות מים זורמים.</p>
        <div className="recommendation">{result.heatingMinutes === null ? 'לא ניתן לבסס זמן חימום שיספיק עד שעת היעד.' :
          result.heatingMinutes === 0 ? 'לפי התרחישים, אין כרגע צורך בחימום חשמלי נוסף.' :
            `כדי לכסות גם את התרחיש הקר ביותר: עד כ־${result.heatingMinutes} דקות חימום עד שעת היעד. התחלה לפי תרחיש זה: ${localTime(new Date(resultTargetMs! - result.heatingMinutes * 60_000))}.`}</div>
        {result.heatingRangeMin !== null && result.heatingRangeMax !== null &&
          result.heatingRangeMin < result.heatingRangeMax && <p className="hint">לפי מצבי המים האפשריים, זמן החימום נע בין {result.heatingRangeMin} ל־{result.heatingRangeMax} דקות. הקצה הגבוה מתאים למצב קר במיוחד; זו אינה מדידה של המצב כעת.</p>}
        <p className="hint">מקדם ביטחון מספרי: אין תוספת אחוזית או דקות קבועות. הקצה המחמיר מחושב כך שיספיק בכל {result.trace.scenarios.length} התרחישים שנבדקו. בחירה במצב מים נוכחי יכולה לצמצם את הפער.</p>
        {forecastRequest && <HeatingPlanCheck request={forecastRequest} />}
        {(heater.initial_report === 'unknown' || Date.now() - Date.parse(heater.state_observed_at) >= 5 * 86_400_000) &&
          <Button type="button" onClick={openSettings}>עדכון מצב המים כדי לדייק</Button>}
        <p className="muted">רמת הביטחון ראשונית. אין מדידה ישירה של חום המים.</p>
        <details><summary>איך חושבה ההמלצה?</summary>
          <ul>{result.reasons.map(v => <li key={v}>{v}</li>)}</ul>
          <p>מזג אוויר מ־{weather && localTime(new Date(weather.retrievedAt))}. הקרינה היא למשטח אופקי באזור {CITIES[heater.city]}{weather?.latitudeApprox !== undefined ? ` (${weather.latitudeApprox}, ${weather.longitudeApprox})` : ''}, ולא מדידה על הקולט.
            {weather?.gridLatitude !== undefined && weather?.gridLongitude !== undefined && ` תא התחזית של הספק: ${weather.gridLatitude.toFixed(2)}, ${weather.gridLongitude.toFixed(2)}.`}</p>
          <p>מודל {result.trace.model}; דוד {heater.capacity_l ?? 'לא ידוע'} ל׳ ({heater.capacity_origin === 'user_known' ? 'ידוע' : 'משוער'}), גוף חימום {heater.heater_power_w} W, זרימת מקלחת {heater.shower_flow_l_min ?? DEFAULTS.showerFlowLMin} ל׳ לדקה.</p>
          {forecastRequest && forecastRequest.startMs !== forecastRequest.nowMs &&
            <p>החישוב מתחיל ב־{localTime(new Date(forecastRequest.startMs!))} ומתחשב בשמש ובאירועים המדווחים מאז.</p>}
        </details></> : <p className="empty">התחזית תופיע כאן לאחר שתבחר את שעת היעד.</p>}
    </div></section>;
}

function Events({ heater, events, rules, busy, action, refresh }: { heater: Heater; events: StoredEvent[]; rules: RecurrenceRule[]; busy: boolean;
  action: (work: () => Promise<void>, success?: string) => Promise<void>; refresh: () => Promise<void> }) {
  const [type, setType] = useState<StoredEvent['type']>('shower');
  const [status, setStatus] = useState<StoredEvent['status']>('confirmed');
  const [time, setTime] = useState(israelInputTime(new Date()));
  const [windowEnd, setWindowEnd] = useState('');
  const [duration, setDuration] = useState(10);
  const [repeatTime, setRepeatTime] = useState('19:00');
  const [repeatEnd, setRepeatEnd] = useState('20:00');
  const [weekdays, setWeekdays] = useState([0,1,2,3,4,5,6]);
  const [historyDays, setHistoryDays] = useState<HistoryDay[]>([]);
  return <section className="grid"><div className="card"><h1>דיווח או תכנון אירוע</h1>
    <p>דיווח מאושר על מקלחת או חימום משפיע על החיזוי. אירוע מתוכנן מוצג כתרחיש עתידי.</p>
    <form onSubmit={e => { e.preventDefault(); void action(async () => {
      if (status === 'confirmed' && Date.parse(israelTimeToUtc(time)) > Date.now() + 60_000)
        throw new Error('אי אפשר לדווח שאירוע עתידי כבר קרה. בחרו "מתוכנן".');
      const { error } = await db!.from('usage_events').insert({ heater_id: heater.id, type, status,
        window_start_utc: israelTimeToUtc(time),
        window_end_utc: windowEnd ? israelTimeToUtc(windowEnd) : null,
        duration_min: duration }); if (error) throw error; await refresh();
    }); }}>
      <div className="form-row"><label>סוג<select value={type} onChange={e => setType(e.target.value as StoredEvent['type'])}>
        <option value="shower">מקלחת</option><option value="electric">חימום חשמלי</option><option value="other">שימוש אחר במים חמים</option>
      </select></label><label>מצב<select value={status} onChange={e => setStatus(e.target.value as StoredEvent['status'])}>
        <option value="confirmed">קרה בפועל</option><option value="planned">מתוכנן</option>
      </select></label></div>
      <label>תחילת אירוע / חלון (שעון ישראל)<input type="datetime-local" required value={time} onChange={e => setTime(e.target.value)} /></label>
      <label>סיום חלון משוער (אופציונלי)<input type="datetime-local" min={time} value={windowEnd} onChange={e => setWindowEnd(e.target.value)} /></label>
      <label>משך בדקות<input type="number" min="1" max="240" required value={duration} onChange={e => setDuration(Number(e.target.value))} /></label>
      <Button className="primary" disabled={busy}>שמור אירוע</Button></form></div>
    <div className="card"><h2>האירועים שלי</h2>
      {events.length === 0 ? <p className="empty">עדיין אין אירועים.</p> : <ul className="event-list">{events.map(e =>
        <li key={e.id}><div><strong>{e.type === 'shower' ? 'מקלחת' : e.type === 'electric' ? 'חימום חשמלי' : 'שימוש אחר'}</strong>
          <small>{localTime(new Date(e.window_start_utc))} · {e.duration_min} דקות · {e.status === 'confirmed' ? 'בוצע' : e.status === 'skipped' ? 'בוטל' : e.status === 'assumed' ? 'משוער' : 'מתוכנן'}</small></div>
          {e.status !== 'skipped' && <Button className="text-button" disabled={busy} onClick={() => void action(async () => {
            const { error } = await db!.from('usage_events').update({ status: 'skipped' }).eq('id', e.id);
            if (error) throw error; await refresh();
          }, 'האירוע בוטל.')}>בטל</Button>}</li>)}</ul>}
      <details><summary>מקלחת קבועה בשבוע</summary><p>אירוע מחזורי נשאר מתוכנן עד שמדווחים שהוא קרה.</p>
        <form onSubmit={e => { e.preventDefault(); void action(async () => {
          const { error } = await db!.from('recurrence_rules').insert({ heater_id: heater.id,
            type: 'shower', weekdays, local_window_start: repeatTime,
            local_window_end: repeatEnd, duration_min: duration,
            effective_from: israelInputTime(new Date()).slice(0, 10) });
          if (error) throw error; await refresh();
        }); }}>
          <fieldset><legend>ימים בשבוע</legend><div className="weekday-row">{['א׳','ב׳','ג׳','ד׳','ה׳','ו׳','ש׳'].map((label, day) =>
            <label className="choice" key={day}><input type="checkbox" checked={weekdays.includes(day)}
              onChange={() => setWeekdays(current => current.includes(day) ? current.filter(v => v !== day) : [...current, day])} />{label}</label>)}</div></fieldset>
          <div className="form-row"><label>מתחיל בערך ב־<input type="time" required value={repeatTime} onChange={e => setRepeatTime(e.target.value)} /></label>
          <label>עד שעה<input type="time" required min={repeatTime} value={repeatEnd} onChange={e => setRepeatEnd(e.target.value)} /></label></div>
          <Button disabled={busy || weekdays.length === 0}>שמור חזרה</Button></form>
        {rules.length > 0 && <ul className="event-list">{rules.map(rule => <li key={rule.id}>
          <span>מקלחת קבועה · {rule.local_window_start.slice(0,5)}–{rule.local_window_end.slice(0,5)}</span>
          <Button className="text-button" disabled={busy} onClick={() => void action(async () => {
            const { error } = await db!.from('recurrence_rules').delete().eq('id', rule.id);
            if (error) throw error; await refresh();
          }, 'החזרה הוסרה.')}>הסר</Button></li>)}</ul>}
      </details>
      <details><summary>הוסף מידע מימים קודמים</summary>
        <form onSubmit={e => { e.preventDefault(); void action(async () => {
          await saveRecentHistory(heater, historyDays); await refresh();
        }, 'הימים הקודמים נשמרו. לחיזוי מתוך תצפית ישנה יש לאשר שכל השימושים מאז דווחו.'); }}>
          <RecentHistoryFields days={historyDays} onChange={setHistoryDays} />
          <Button disabled={busy || historyDays.length === 0}>שמור ימים קודמים</Button>
        </form>
      </details>
    </div></section>;
}

function Feedback({ heater, busy, action }: { heater: Heater; busy: boolean;
  action: (work: () => Promise<void>, success?: string) => Promise<void> }) {
  const [category, setCategory] = useState<FeedbackCategory>('enough');
  const [note, setNote] = useState('');
  const [heat, setHeat] = useState(40);
  const [showerMin, setShowerMin] = useState(12);
  const [calibrationStart, setCalibrationStart] = useState<InitialReport>('unknown');
  const [linkPrevious, setLinkPrevious] = useState(false);
  const [previous, setPrevious] = useState<{ id: string; target_at: string } | null>(null);
  const [history, setHistory] = useState<{ category: FeedbackCategory; created_at: string }[]>([]);
  const [diagnosis, setDiagnosis] = useState('');
  useEffect(() => {
    let live = true;
    void Promise.all([
      db!.from('predictions').select('id,target_at').eq('heater_id', heater.id)
        .order('created_at', { ascending: false }).limit(1),
      db!.from('feedback').select('category,created_at').eq('heater_id', heater.id)
        .order('created_at', { ascending: false }).limit(30),
    ]).then(([predictions, feedback]) => {
      if (!live) return;
      if (predictions.data?.length) setPrevious(predictions.data[0]);
      if (feedback.data) setHistory(feedback.data as typeof history);
    });
    return () => { live = false; };
  }, [heater.id]);
  return <section className="grid"><div className="card"><h1>איך היו המים?</h1>
    <p>שאלה אחת, חמש אפשרויות. התשובה נשמרת כתצפית איכותנית ואינה מתורגמת לטמפרטורה מדודה.</p>
    {previous && <label className="choice"><input type="checkbox" checked={linkPrevious}
      onChange={e => setLinkPrevious(e.target.checked)} />קשר לתחזית האחרונה ליעד {localTime(new Date(previous.target_at))}, אם היא שייכת למקלחת זו</label>}
    <form onSubmit={e => { e.preventDefault(); void action(async () => {
      const { error } = await db!.from('feedback').insert({ heater_id: heater.id,
        prediction_id: linkPrevious ? previous?.id ?? null : null, category, note: note || null });
      if (error) throw error; setNote('');
      setHistory(items => [{ category, created_at: new Date().toISOString() }, ...items].slice(0, 30));
    }, 'הפידבק נשמר. כרגע הוא אינו משנה אוטומטית פרמטרים מתוך תצפית יחידה.'); }}>
      <fieldset><legend>מה קרה במקלחת?</legend>{Object.entries(feedbackLabels).map(([value, label]) =>
        <label className="choice" key={value}><input type="radio" name="feedback" value={value} checked={category === value}
          onChange={() => setCategory(value as FeedbackCategory)} /> {label}</label>)}</fieldset>
      <label>הערה (אופציונלית)<textarea maxLength={1000} value={note} onChange={e => setNote(e.target.value)} /></label>
      <Button className="primary" disabled={busy}>שמור פידבק</Button></form>
      <details><summary>בדוק מחדש את החיזוי</summary>
        <p>הבדיקה מסכמת דפוסי דיווח ואינה משנה את המודל מתוך מספר קטן של תשובות.</p>
        <Button type="button" onClick={() => {
          if (history.length < 3) setDiagnosis('יש עדיין מעט מדי דיווחים כדי לזהות דפוס.');
          else {
            const shortages = history.filter(item => ['cold_at_start','ran_out_midway','almost_enough'].includes(item.category)).length;
            setDiagnosis(shortages >= 3 ?
              'דיווחת על כמה מקרים של חוסר. כדאי לבדוק את נפח הדוד, זמן ההמתנה בצינור ושימושים שלא דווחו לפני שינוי הנחות החימום.' :
              'לא זוהה דפוס חוסר חוזר. המשך דיווחים בתקופות ומזג אוויר שונים יעזור להעריך את התחזית.');
          }
        }}>נתח דיווחים</Button>
        {diagnosis && <p role="status">{diagnosis}</p>}
      </details></div>
    <div className="card"><h2>ניסוי כיול ידני</h2>
      <p>אפשר לתעד מצב התחלתי, זמן חימום ומקלחת. ניסוי יחיד לא קובע מהו נפח הדוד או יעילות הקולט.</p>
      <form onSubmit={e => { e.preventDefault(); void action(async () => {
        const { error } = await db!.from('calibration_sessions').insert({ heater_id: heater.id,
          start_report: calibrationStart, heating_minutes: heat, shower_minutes: showerMin,
          feedback_category: category }); if (error) throw error;
      }, 'הניסוי נשמר. נדרשות תצפיות נוספות לפני התאמה אוטומטית של המודל.'); }}>
        <label>מצב המים לפני החימום<select value={calibrationStart} onChange={e => setCalibrationStart(e.target.value as InitialReport)}>
          {Object.entries(labels).map(([key, text]) => <option key={key} value={key}>{text}</option>)}</select></label>
        <label>דקות חימום<input type="number" min="0" max="240" required value={heat} onChange={e => setHeat(Number(e.target.value))} /></label>
        <label>דקות מקלחת<input type="number" min="0" max="240" required value={showerMin} onChange={e => setShowerMin(Number(e.target.value))} /></label>
        <p className="hint">הניסוי ישמור גם את בחירת הפידבק הנוכחית: {feedbackLabels[category]}.</p>
        <Button disabled={busy}>תעד ניסוי</Button></form></div></section>;
}

function Settings({ heater, busy, action, refresh }: { heater: Heater; busy: boolean;
  action: (work: () => Promise<void>, success?: string) => Promise<void>; refresh: () => Promise<void> }) {
  const [capacity, setCapacity] = useState(String(heater.capacity_l ?? ''));
  const [power, setPower] = useState(String(heater.heater_power_w));
  const [collector, setCollector] = useState(String(heater.collector_area_m2));
  const [pipe, setPipe] = useState(String(heater.pipe_wait_seconds));
  const [flow, setFlow] = useState(String(heater.shower_flow_l_min ?? DEFAULTS.showerFlowLMin));
  const [lat, setLat] = useState(heater.latitude_approx === null ? '' : String(heater.latitude_approx));
  const [lon, setLon] = useState(heater.longitude_approx === null ? '' : String(heater.longitude_approx));
  const [report, setReport] = useState<InitialReport>('unknown');
  const [shade, setShade] = useState(heater.shade);
  const [cleanliness, setCleanliness] = useState(heater.cleanliness);
  const [configuration, setConfiguration] = useState(heater.configuration_type);
  const [deleteText, setDeleteText] = useState('');
  async function exportData() {
    await action(async () => {
      const tables = ['usage_events', 'recurrence_rules', 'predictions', 'feedback',
        'initial_state_observations', 'calibration_sessions', 'model_parameter_versions'] as const;
      const collections = await Promise.all(tables.map(async table => {
        const rows: unknown[] = [];
        const pageSize = 500;
        for (let offset = 0;; offset += pageSize) {
          const { data, error } = await db!.from(table).select('*').eq('heater_id', heater.id)
            .order('created_at', { ascending: true }).order('id', { ascending: true })
            .range(offset, offset + pageSize - 1);
          if (error) throw error;
          rows.push(...(data ?? []));
          if (!data || data.length < pageSize) break;
        }
        return [table, rows] as const;
      }));
      const blob = new Blob([JSON.stringify({ exported_at: new Date().toISOString(),
        heater, ...Object.fromEntries(collections) }, null, 2)], { type: 'application/json' });
      const link = document.createElement('a'); link.href = URL.createObjectURL(blob);
      link.download = 'showerready-export.json'; link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
    }, 'הנתונים יוצאו לקובץ JSON.');
  }
  return <section className="grid"><div className="card"><h1>הגדרות הדוד</h1>
    <p>הנתונים שהזנת בעצמך נשמרים בנפרד מהערכות המערכת. דיווח חדש על מצב המים מעגן את החיזוי מכאן והלאה.</p>
    <form onSubmit={e => { e.preventDefault(); void action(async () => {
      const location = parseOptionalLocation(lat, lon);
      const updated = { capacity_l: capacity ? Number(capacity) : null,
        capacity_origin: capacity ? 'user_known' : 'unknown',
        latitude_approx: location?.latitude ?? null, longitude_approx: location?.longitude ?? null,
        heater_power_w: Number(power), collector_area_m2: Number(collector),
        pipe_wait_seconds: Number(pipe), shower_flow_l_min: Number(flow),
        shade, cleanliness, configuration_type: configuration };
      const { error } = await db!.from('heater_systems').update(updated).eq('id', heater.id);
      if (error) throw error;
      await refresh();
    }); }}>
      <label>נפח ידוע בליטרים<input type="number" min="20" max="2000" value={capacity} onChange={e => setCapacity(e.target.value)} /></label>
      <LocationFields lat={lat} lon={lon} onLat={setLat} onLon={setLon} />
      <div className="form-row"><label>הספק גוף חימום (W)<input type="number" min="0" max="10000" value={power} onChange={e => setPower(e.target.value)} /></label>
      <label>שטח קולט משוער (מ״ר)<input type="number" step="0.1" min="0" max="20" value={collector} onChange={e => setCollector(e.target.value)} /></label></div>
      <label>זרימת המקלחת (ליטרים לדקה)<input type="number" step="0.1" min="1" max="30" required value={flow} onChange={e => setFlow(e.target.value)} /></label>
      <p className="hint">אם תרצה למדוד: מלא כלי בנפח ידוע כשזרם המקלחת רגיל, וחלק את נפח הכלי בליטרים בזמן המילוי בשניות כפול 60. למשל 5 ליטרים ב־30 שניות הם 10 ליטרים לדקה. הערך 6 הוא הנחה ראשונית.</p>
      <label>המתנה למים חמים בצינור (שניות)<input type="number" min="0" max="600" value={pipe} onChange={e => setPipe(e.target.value)} /></label>
      <details><summary>אפשרויות מתקדמות</summary>
        <label>הצללה<select value={shade} onChange={e => setShade(e.target.value as Heater['shade'])}>
          <option value="unknown">לא יודע</option><option value="none">ללא הצללה חריגה</option><option value="partial">חלקית</option></select></label>
        <label>מצב הקולט<select value={cleanliness} onChange={e => setCleanliness(e.target.value as Heater['cleanliness'])}>
          <option value="unknown">לא יודע</option><option value="normal">ללא בעיה ידועה</option><option value="suspected">חשד ללכלוך</option></select></label>
        <label>תצורה<select value={configuration} onChange={e => setConfiguration(e.target.value as Heater['configuration_type'])}>
          <option value="regular">דוד וקולט פרטיים</option><option value="unknown">לא יודע</option><option value="other">מערכת אחרת</option></select></label>
      </details>
      <Button className="primary" disabled={busy}>שמור הגדרות</Button></form>
      <form onSubmit={e => { e.preventDefault(); void action(async () => {
        const { error } = await db!.rpc('record_initial_state', { target_heater: heater.id, new_report: report });
        if (error) throw error; await refresh();
      }, 'מצב המים עודכן מכאן והלאה, בלי למחוק אירועים קודמים.'); }}>
        <label>עדכון מצב המים כעת<select value={report} onChange={e => setReport(e.target.value as InitialReport)}>
          {Object.entries(labels).map(([key, value]) => <option key={key} value={key}>{value}</option>)}</select></label>
        <Button disabled={busy}>שמור תצפית חדשה</Button>
      </form></div>
    <div className="card"><h2>הנתונים שלי</h2><p>אפשר לייצא את נתוני הדוד, האירועים, החזרות, התחזיות והדיווחים שלך.</p>
      <Button disabled={busy} onClick={() => void exportData()}>ייצוא JSON</Button>
      <details><summary>מחיקת החשבון וכל הנתונים</summary>
        <p>המחיקה סופית ותסיר את חשבון ההתחברות ואת כל נתוני הדוד. מומלץ לייצא את הנתונים קודם.</p>
        <label>כדי לאשר, הקלד DELETE<input value={deleteText} onChange={e => setDeleteText(e.target.value)} autoComplete="off" /></label>
        <Button className="danger" disabled={busy || deleteText !== 'DELETE'} onClick={() => {
          if (!window.confirm('למחוק לצמיתות את חשבון ShowerReady ואת כל הנתונים שלו?')) return;
          void action(async () => {
          const { error } = await db!.functions.invoke('delete-account', { body: { confirmation: deleteText } });
          if (error) throw error;
          await db!.auth.signOut();
          }, 'החשבון נמחק.');
        }}>מחק חשבון</Button>
      </details>
    </div></section>;
}

createRoot(document.getElementById('root')!).render(<React.StrictMode><App /></React.StrictMode>);

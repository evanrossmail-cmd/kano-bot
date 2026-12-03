/** Real forecasts from Open-Meteo (open data, no key, no account). */
const WMO: Record<number, string> = {
  0: 'Clear', 1: 'Mostly clear', 2: 'Partly cloudy', 3: 'Overcast', 45: 'Fog', 48: 'Freezing fog', 51: 'Light drizzle', 53: 'Drizzle', 55: 'Heavy drizzle',
  56: 'Freezing drizzle', 57: 'Freezing drizzle', 61: 'Light rain', 63: 'Rain', 65: 'Heavy rain', 66: 'Freezing rain', 67: 'Freezing rain',
  71: 'Light snow', 73: 'Snow', 75: 'Heavy snow', 77: 'Snow grains', 80: 'Light showers', 81: 'Showers', 82: 'Heavy showers', 85: 'Snow showers', 86: 'Heavy snow showers',
  95: 'Thunderstorm', 96: 'Thunderstorm with hail', 99: 'Thunderstorm with hail',
};
const cond = (code: number) => WMO[code] ?? 'Unknown';

export interface Forecast {
  location: string; updatedAt: number; source: string;
  current: { tempC: number; feelsLikeC: number | null; condition: string; windKph: number | null; humidity: number | null };
  days: { date: string; minC: number; maxC: number; condition: string; rainChance: number | null }[];
}

async function getJson(url: string): Promise<any> {
  const r = await fetch(url, { signal: AbortSignal.timeout(12_000) });
  if (!r.ok) throw new Error(`Weather service answered ${r.status}`);
  return r.json();
}

export async function forecast(place: string): Promise<Forecast> {
  const geo = await getJson(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&name=${encodeURIComponent(place)}`);
  const g = geo?.results?.[0];
  if (!g) throw new Error(`No place called "${place}" was found.`);
  const f = await getJson(
    `https://api.open-meteo.com/v1/forecast?latitude=${g.latitude}&longitude=${g.longitude}&timezone=auto&forecast_days=5` +
      '&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
  );
  const c = f.current ?? {};
  const d = f.daily ?? {};
  return {
    location: [g.name, g.admin1, g.country].filter((x, i, a) => x && a.indexOf(x) === i).join(', '),
    updatedAt: c.time ? Date.parse(`${c.time}:00${offset(f.utc_offset_seconds ?? 0)}`) || Date.now() : Date.now(),
    source: 'Open-Meteo',
    current: { tempC: c.temperature_2m, feelsLikeC: c.apparent_temperature ?? null, condition: cond(c.weather_code), windKph: c.wind_speed_10m ?? null, humidity: c.relative_humidity_2m ?? null },
    days: (d.time ?? []).map((date: string, i: number) => ({ date, minC: d.temperature_2m_min?.[i], maxC: d.temperature_2m_max?.[i], condition: cond(d.weather_code?.[i]), rainChance: d.precipitation_probability_max?.[i] ?? null })),
  };
}
function offset(sec: number) {
  const s = sec < 0 ? '-' : '+';
  const a = Math.abs(sec);
  return `${s}${String(Math.floor(a / 3600)).padStart(2, '0')}:${String(Math.floor((a % 3600) / 60)).padStart(2, '0')}`;
}

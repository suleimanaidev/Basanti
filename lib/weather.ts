"use client";

export type Weather = {
  city: string;
  tempC: number;
  windKmh: number;
  code: number;
  isDay: boolean;
};

const WMO: Record<number, { label: string; icon: string }> = {
  0: { label: "Clear", icon: "☀" },
  1: { label: "Mainly clear", icon: "☀" },
  2: { label: "Partly cloudy", icon: "☁" },
  3: { label: "Overcast", icon: "☁" },
  45: { label: "Fog", icon: "≈" },
  48: { label: "Rime fog", icon: "≈" },
  51: { label: "Light drizzle", icon: "☂" },
  53: { label: "Drizzle", icon: "☂" },
  55: { label: "Heavy drizzle", icon: "☂" },
  61: { label: "Light rain", icon: "☂" },
  63: { label: "Rain", icon: "☂" },
  65: { label: "Heavy rain", icon: "☂" },
  71: { label: "Light snow", icon: "❄" },
  73: { label: "Snow", icon: "❄" },
  75: { label: "Heavy snow", icon: "❄" },
  80: { label: "Rain showers", icon: "☂" },
  81: { label: "Showers", icon: "☂" },
  82: { label: "Violent showers", icon: "☂" },
  95: { label: "Thunderstorm", icon: "⚡" },
  96: { label: "Storm + hail", icon: "⚡" },
  99: { label: "Heavy storm", icon: "⚡" },
};

export function weatherLabel(code: number) {
  return WMO[code] ?? { label: "—", icon: "○" };
}

// Weather data is cached for 15 minutes so repeated mounts / city toggles do
// not hit the public APIs again.
const WEATHER_CACHE_TTL_MS = 15 * 60 * 1000;
const WEATHER_CACHE_PREFIX = "basanti:weather:v1:";

function readWeatherCache(key: string): Weather | null {
  try {
    const raw = localStorage.getItem(WEATHER_CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { at?: number; weather?: Weather };
    if (!parsed?.at || Date.now() - parsed.at > WEATHER_CACHE_TTL_MS) return null;
    return parsed.weather ?? null;
  } catch {
    return null;
  }
}

function writeWeatherCache(key: string, weather: Weather) {
  try {
    localStorage.setItem(
      WEATHER_CACHE_PREFIX + key,
      JSON.stringify({ at: Date.now(), weather })
    );
  } catch {
    /* ignore storage errors */
  }
}

async function geocode(city: string): Promise<{ lat: number; lon: number; name: string } | null> {
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(city)}&count=1&language=en&format=json`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const data = await res.json();
  const r = data?.results?.[0];
  if (!r) return null;
  return { lat: r.latitude, lon: r.longitude, name: r.name };
}

async function reverseGeocode(lat: number, lon: number): Promise<string> {
  // Open-Meteo has no reverse geocoding; use bigdatacloud free endpoint.
  try {
    const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
    const res = await fetch(url);
    if (res.ok) {
      const d = await res.json();
      return d.city || d.locality || d.principalSubdivision || "Your location";
    }
  } catch {
    /* ignore */
  }
  return "Your location";
}

export async function fetchWeather(city?: string): Promise<Weather | null> {
  const cacheKey = city && city.trim() ? `city:${city.trim().toLocaleLowerCase()}` : "geo";
  const cached = readWeatherCache(cacheKey);
  if (cached) return cached;

  let lat: number;
  let lon: number;
  let name: string;

  if (city && city.trim()) {
    const g = await geocode(city.trim());
    if (!g) return null;
    lat = g.lat;
    lon = g.lon;
    name = g.name;
  } else {
    // Try browser geolocation.
    const pos = await new Promise<GeolocationPosition | null>((resolve) => {
      if (!navigator?.geolocation) return resolve(null);
      navigator.geolocation.getCurrentPosition(
        (p) => resolve(p),
        () => resolve(null),
        { timeout: 8000 }
      );
    });
    if (!pos) {
      // Fallback to a default city.
      const g = await geocode("Lahore");
      if (!g) return null;
      lat = g.lat;
      lon = g.lon;
      name = g.name;
    } else {
      lat = pos.coords.latitude;
      lon = pos.coords.longitude;
      name = await reverseGeocode(lat, lon);
    }
  }

  const url = `https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}&current=temperature_2m,wind_speed_10m,weather_code,is_day`;
  const res = await fetch(url);
  if (!res.ok) return null;
  const d = await res.json();
  const c = d?.current;
  if (!c) return null;
  const result: Weather = {
    city: name,
    tempC: Math.round(c.temperature_2m),
    windKmh: Math.round(c.wind_speed_10m),
    code: c.weather_code,
    isDay: c.is_day === 1,
  };
  writeWeatherCache(cacheKey, result);
  return result;
}

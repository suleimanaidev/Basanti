"use client";

import { weatherLabel, type Weather } from "@/lib/weather";

/** Compact weather pill shown in the center of the top header. */
export default function WeatherCard({
  weather: w,
  loading,
  err,
  cityInput,
  setCityInput,
  onCity,
}: {
  weather: Weather | null;
  loading: boolean;
  err: string | null;
  cityInput: string;
  setCityInput: (v: string) => void;
  onCity: (c: string) => void;
}) {
  const wl = w ? weatherLabel(w.code) : null;
  return (
    <div className="weather-pill glass glass-glow" aria-label="Weather">
      {loading ? (
        <span className="weather-pill-loading">Loading weather…</span>
      ) : err ? (
        <span className="weather-pill-err">{err}</span>
      ) : w && wl ? (
        <>
          <span className="weather-pill-icon" aria-hidden="true">{wl.icon}</span>
          <span className="weather-pill-temp">{w.tempC}°C</span>
          <span className="weather-pill-city" dir="auto">{w.city}</span>
          <span className="weather-pill-desc">{wl.label} · {w.windKmh} km/h</span>
        </>
      ) : null}
      <form
        className="weather-pill-form"
        onSubmit={(e) => {
          e.preventDefault();
          onCity(cityInput);
        }}
      >
        <input
          value={cityInput}
          onChange={(e) => setCityInput(e.target.value)}
          placeholder="City…"
          dir="auto"
          aria-label="Change city"
        />
        <button type="submit">Set</button>
      </form>
    </div>
  );
}

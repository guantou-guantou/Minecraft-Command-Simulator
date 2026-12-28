import type { Weather } from './types.ts';
import type { World } from './world.ts';

export const DAY_TICKS = 24000;

/** Tick of the day each name stands for (probe pack 10, group B). */
export const TIME_NAMES: Record<string, number> = { day: 1000, noon: 6000, sunset: 12000, night: 13000, midnight: 18000, sunrise: 23000 };

export const daytime = (w: World) => w.time % DAY_TICKS;
export const dayNumber = (w: World) => Math.floor(w.time / DAY_TICKS);

/**
 * `time set <name>`: the clock only moves forward, to the next time the day reaches `value` (probe pack 10, B01 to B08).
 * When it is that very tick already the clock stays; the game was not asked about that case.
 */
export function setDaytime(w: World, value: number): void {
  const today = dayNumber(w) * DAY_TICKS + value;
  w.time = today >= w.time ? today : today + DAY_TICKS;
}

/**
 * What the weather turns into when its duration runs out (probe pack 10, C01 to C04). It looks like the game keeps one flag for
 * rain and one for thunder and turns both over: rain becomes thunder, thunder becomes clear, clear becomes thunder.
 */
const WEATHER_AFTER: Record<Weather, Weather> = { rain: 'thunder', thunder: 'clear', clear: 'thunder' };

/** 0 ticks is 06:00, as in the game. */
export function clockText(ticks: number): string {
  const minutes = Math.floor((((ticks % DAY_TICKS) / DAY_TICKS) * 24 * 60 + 6 * 60) % (24 * 60));
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** One game tick of the world clock and the weather timer. */
export function tickWorld(w: World): void {
  w.gameTime++;
  if (w.gamerules.dodaylightcycle !== false) w.time++;
  if (w.weatherTicks > 0 && --w.weatherTicks === 0) w.weather = WEATHER_AFTER[w.weather];
}
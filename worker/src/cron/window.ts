import { liveSubscriptions } from '../mcp/events';
import { OWNER_ID } from '../owner/config';

export interface PollingSettings {
  timezone: string;
  /** Local hour polling starts, 0 to 23. */
  start_hour: number;
  /** Local hour polling stops, 1 to 24. Earlier than the start means overnight. */
  end_hour: number;
}
/** US Eastern, following daylight saving. */
export const defaults: PollingSettings = {
  timezone: 'America/New_York',
  start_hour: 8,
  end_hour: 23,
};

export function validTimezone(value: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export async function pollingSettings(db: D1Database, owner: string): Promise<PollingSettings> {
  return (
    (await db
      .prepare('SELECT timezone,start_hour,end_hour FROM polling_settings WHERE owner=?')
      .bind(owner)
      .first<PollingSettings>()) ?? defaults
  );
}

export function withinHours(s: PollingSettings, now: number) {
  const hour = Number(
    new Intl.DateTimeFormat('en-US', {
      timeZone: s.timezone,
      hour: 'numeric',
      hourCycle: 'h23',
    }).format(now * 1000),
  );
  return s.start_hour < s.end_hour
    ? hour >= s.start_hour && hour < s.end_hour
    : hour >= s.start_hour || hour < s.end_hour;
}

export type PollingState = 'on' | 'no_callback' | 'quiet_hours' | 'paused';
/** Data nobody can be woken for is not worth collecting on a timer. */
export async function pollingState(env: Env, now: number): Promise<PollingState> {
  const paused = await env.DB.prepare('SELECT paused FROM owner_control WHERE owner=?')
    .bind(OWNER_ID)
    .first<number>('paused');
  if (paused) return 'paused';
  if (!(await liveSubscriptions(env, now)).length) return 'no_callback';
  return withinHours(await pollingSettings(env.DB, OWNER_ID), now) ? 'on' : 'quiet_hours';
}

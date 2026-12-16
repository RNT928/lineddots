import { apiFetch } from './backend';

// Coarse player-journey steps for the admin funnel (server/telemetry.ts).
// Fire-and-forget: a failed report never touches gameplay.
export type FunnelStep = 'menu' | 'match_start' | 'practice_start';
export type FunnelMode = 'online' | 'solo' | 'training' | 'challenge' | 'spectate';

let menuReported = false;
let enabled = true;

// Declining online features on the welcome card (or turning them off in
// Settings) stops these usage counts too.
export function setTelemetryEnabled(on: boolean): void {
  enabled = on;
}

export function trackStep(step: FunnelStep, mode?: FunnelMode): void {
  if (!enabled) return;
  if (step === 'menu') {
    if (menuReported) return; // once per page load
    menuReported = true;
  }
  apiFetch('/api/telemetry', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ step, mode }),
    keepalive: true,
  }).catch(() => {});
}

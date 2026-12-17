export const SLOTS_UTC = [1, 5, 9, 13, 17];
export const DURATION_MS = 60 * 60 * 1000;

export function tournamentsFor(now: number) {
  const day = now - (now % 86_400_000);
  return SLOTS_UTC.map((hour) => {
    const startsAt = day + hour * 3_600_000;
    return { id: `t-${startsAt}`, startsAt, endsAt: startsAt + DURATION_MS };
  });
}

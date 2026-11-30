export const DEFAULT_ACTIVITY_TAKE = 60;
export const MAX_ACTIVITY_TAKE = 200;

export function parseActivityTake(raw: string | null): number | null {
  if (raw === null) return DEFAULT_ACTIVITY_TAKE;
  if (!/^[1-9]\d*$/.test(raw)) return null;
  const take = Number(raw);
  return Number.isSafeInteger(take) && take <= MAX_ACTIVITY_TAKE ? take : null;
}

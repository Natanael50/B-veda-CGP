export function failedAttemptIncrementData() {
  return { failedAttempts: { increment: 1 } };
}

export function shouldLockAfterAttempts(failedAttempts: number, limit: number): boolean {
  return Number.isInteger(failedAttempts) && failedAttempts >= limit;
}

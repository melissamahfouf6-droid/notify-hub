/**
 * BullMQ calls this after a failed attempt. `attemptsMade` is 1 after the first
 * failure, so the schedule is 1 minute, then 5, then 15.
 */
export function delayForAttempt(scheduleMs: readonly number[], attemptsMade: number): number {
  if (scheduleMs.length === 0) {
    throw new Error("retry schedule is empty");
  }
  const index = Math.min(Math.max(attemptsMade, 1), scheduleMs.length) - 1;
  return scheduleMs[index] ?? scheduleMs[scheduleMs.length - 1] ?? 0;
}

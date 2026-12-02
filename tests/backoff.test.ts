import { describe, expect, it } from "vitest";
import { delayForAttempt } from "../src/backoff.js";
import { PRODUCTION_RETRY_SCHEDULE_MS } from "../src/config.js";

describe("retry schedule", () => {
  it("uses 1 minute, 5 minutes, then 15 minutes", () => {
    expect(PRODUCTION_RETRY_SCHEDULE_MS).toEqual([60_000, 300_000, 900_000]);
    expect(delayForAttempt(PRODUCTION_RETRY_SCHEDULE_MS, 1)).toBe(60_000);
    expect(delayForAttempt(PRODUCTION_RETRY_SCHEDULE_MS, 2)).toBe(300_000);
    expect(delayForAttempt(PRODUCTION_RETRY_SCHEDULE_MS, 3)).toBe(900_000);
    expect(delayForAttempt(PRODUCTION_RETRY_SCHEDULE_MS, 4)).toBe(900_000);
  });
});

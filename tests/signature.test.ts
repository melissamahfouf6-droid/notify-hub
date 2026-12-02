import { describe, expect, it } from "vitest";
import { signBody, verifySignature } from "../src/signature.js";

describe("HMAC signatures", () => {
  it("accepts a signature of the raw body and rejects a different body", () => {
    const body = Buffer.from('{"type":"order.confirmed"}');
    const header = signBody("dev-ingest-secret", body);
    expect(header.startsWith("sha256=")).toBe(true);
    expect(verifySignature("dev-ingest-secret", body, header)).toBe(true);
    expect(verifySignature("dev-ingest-secret", Buffer.from('{"type":"other"}'), header)).toBe(false);
    expect(verifySignature("other-secret", body, header)).toBe(false);
    expect(verifySignature("dev-ingest-secret", body, undefined)).toBe(false);
  });
});

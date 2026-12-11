import { describe, it, expect } from "vitest";
import { FixedWindowRateLimiter, clientIpFromHeaders } from "@/lib/rateLimit";

describe("FixedWindowRateLimiter", () => {
  it("allows up to the limit, then blocks with a retry-after", () => {
    let t = 1_000;
    const rl = new FixedWindowRateLimiter(() => t);
    for (let i = 0; i < 3; i++) {
      const r = rl.check("1.2.3.4", 3, 60_000);
      expect(r.ok).toBe(true);
      expect(r.remaining).toBe(2 - i);
    }
    const blocked = rl.check("1.2.3.4", 3, 60_000);
    expect(blocked.ok).toBe(false);
    expect(blocked.retryAfterSec).toBe(60);
    // Window rolls over.
    t += 60_001;
    expect(rl.check("1.2.3.4", 3, 60_000).ok).toBe(true);
  });

  it("tracks different keys independently", () => {
    const rl = new FixedWindowRateLimiter(() => 0);
    expect(rl.check("a", 1, 60_000).ok).toBe(true);
    expect(rl.check("a", 1, 60_000).ok).toBe(false);
    expect(rl.check("b", 1, 60_000).ok).toBe(true);
  });
});

describe("clientIpFromHeaders", () => {
  it("prefers cf-connecting-ip, then x-forwarded-for first hop", () => {
    expect(clientIpFromHeaders(new Headers({ "cf-connecting-ip": "9.9.9.9" }))).toBe("9.9.9.9");
    expect(
      clientIpFromHeaders(new Headers({ "x-forwarded-for": "1.1.1.1, 2.2.2.2" }))
    ).toBe("1.1.1.1");
    expect(clientIpFromHeaders(new Headers())).toBe("unknown");
  });
});

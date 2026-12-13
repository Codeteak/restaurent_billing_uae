import { describe, expect, it } from "vitest";
import { clientInfo, describeDevice } from "./device";

describe("describeDevice", () => {
  it("names common browsers in plain words", () => {
    expect(
      describeDevice(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
      )
    ).toBe("Chrome on Windows");
    expect(
      describeDevice(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
      )
    ).toBe("Safari on iPhone");
    expect(
      describeDevice(
        "Mozilla/5.0 (Linux; Android 14; SM-T500) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
      )
    ).toBe("Chrome on Android tablet");
    expect(describeDevice(null)).toBeNull();
    expect(describeDevice("curl/8.0")).toBe("Unknown device");
  });

  it("uses the visitor IP behind Cloudflare", () => {
    const h = new Map([
      ["x-forwarded-for", "172.68.239.253"],
      ["cf-connecting-ip", "94.200.1.2"],
    ]);
    expect(clientInfo({ get: (k) => h.get(k) ?? null }).ip).toBe("94.200.1.2");
  });
});

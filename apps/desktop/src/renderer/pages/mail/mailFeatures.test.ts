import { afterEach, describe, expect, it, vi } from "vitest";

import { openOnGoogle } from "./mailFeatures";

// Review F5a (5): l'app apre fuori solo Gmail e Google Docs, qualunque link arrivi.
describe("openOnGoogle", () => {
  afterEach(() => vi.restoreAllMocks());

  it("Gmail e un Google Doc si aprono", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openOnGoogle("https://mail.google.com/mail/u/0/#all/abc");
    openOnGoogle("https://docs.google.com/document/d/abc");
    expect(open).toHaveBeenCalledTimes(2);
  });

  // 1° dic 2026: Meet, Calendar e Maps nella build app («Join», «Open in Google Calendar», il luogo).
  it("Meet, Google Calendar e un luogo su Google Maps si aprono", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openOnGoogle("https://meet.google.com/abc-defg-hij");
    openOnGoogle("https://calendar.google.com/calendar/");
    openOnGoogle("https://www.google.com/maps/search/?api=1&query=Milano");
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("un altro host no (anche uno che lo imita)", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openOnGoogle("https://evil.test/document/d/abc");
    openOnGoogle("https://docs.google.com.evil.test/document/d/abc");
    openOnGoogle("javascript:alert(1)");
    openOnGoogle("https://meet.google.com.evil.test/abc");
    openOnGoogle("https://www.google.com/url?q=https://evil.test");
    expect(open).not.toHaveBeenCalled();
  });

  it("revisione della #178: `..` e `%2e%2e` non portano fuori da /maps/ o /calendar/ (il redirect di Google)", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openOnGoogle("https://www.google.com/maps/../url?q=https://evil.test");
    openOnGoogle("https://www.google.com/maps/%2e%2e/url?q=https://evil.test");
    openOnGoogle("https://www.google.com/calendar/%2E%2E/url?q=https://evil.test");
    openOnGoogle("https://www.google.com/mapsx/url");
    openOnGoogle("http://mail.google.com/mail/");
    openOnGoogle("https://user@mail.google.com.evil.test/");
    expect(open).not.toHaveBeenCalled();
  });

  it("il link di un evento di Google Calendar (htmlLink: www.google.com/calendar/event?eid=…) si apre", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openOnGoogle("https://www.google.com/calendar/event?eid=YWJjIGRlZkBn");
    expect(open).toHaveBeenCalledTimes(1);
  });
});

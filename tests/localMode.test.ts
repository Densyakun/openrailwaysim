import { afterEach, describe, expect, it } from "vitest";
import { hasSaveUrlQuery, isLocalMode } from "@/lib/client/localMode";

function setSearch(search: string) {
  window.history.replaceState(null, "", `/${search}`);
}

afterEach(() => {
  setSearch("");
});

describe("isLocalMode", () => {
  it("is false by default", () => {
    setSearch("");
    expect(isLocalMode()).toBe(false);
    expect(hasSaveUrlQuery()).toBe(false);
  });

  it("is true with ?local", () => {
    setSearch("?local");
    expect(isLocalMode()).toBe(true);
  });

  it("is true when a save URL is specified with ?save", () => {
    setSearch("?save=https://example.com/save.json");
    expect(hasSaveUrlQuery()).toBe(true);
    expect(isLocalMode()).toBe(true);
  });

  it("is true when a save URL is specified with ?saveUrl", () => {
    setSearch("?saveUrl=https://example.com/save.json");
    expect(hasSaveUrlQuery()).toBe(true);
    expect(isLocalMode()).toBe(true);
  });

  it("starts in single play even when ?local=0 is also given", () => {
    setSearch("?local=0&save=https://example.com/save.json");
    expect(isLocalMode()).toBe(true);
  });

  it("ignores an empty save URL", () => {
    setSearch("?save=");
    expect(hasSaveUrlQuery()).toBe(false);
    expect(isLocalMode()).toBe(false);
  });
});

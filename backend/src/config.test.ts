import { describe, expect, it } from "vitest";
import { EXAMPLE_OWNER_PASSWORD, readPlatformOwner } from "./config";

const owner = {
  PLATFORM_WORKSPACE: "acme",
  PLATFORM_OWNER_EMAIL: "Owner@Acme.Test",
  PLATFORM_OWNER_PASSWORD: "a-password-of-my-own",
};

describe("the platform owner in the settings", () => {
  it("is nobody when none of the three settings are given", () => {
    expect(readPlatformOwner({}, "vyrondb.dev")).toBeNull();
    // An empty line in .env means "not set".
    expect(
      readPlatformOwner(
        { PLATFORM_WORKSPACE: "", PLATFORM_OWNER_EMAIL: "  ", PLATFORM_OWNER_PASSWORD: "" },
        "vyrondb.dev",
      ),
    ).toBeNull();
    // Names by themselves name nobody.
    expect(readPlatformOwner({ PLATFORM_WORKSPACE_NAME: "Acme Inc" }, "vyrondb.dev")).toBeNull();
  });

  it("is read from the address, the email and the password, with names filled in", () => {
    expect(readPlatformOwner(owner, "vyrondb.dev")).toEqual({
      workspace: "acme",
      workspaceName: "Acme",
      ownerName: "Platform owner",
      email: "owner@acme.test",
      password: "a-password-of-my-own",
    });
    expect(
      readPlatformOwner(
        {
          ...owner,
          PLATFORM_WORKSPACE: " Acme-Corp ",
          PLATFORM_WORKSPACE_NAME: "Acme Inc",
          PLATFORM_OWNER_NAME: "Asha",
        },
        "vyrondb.dev",
      ),
    ).toMatchObject({ workspace: "acme-corp", workspaceName: "Acme Inc", ownerName: "Asha" });
  });

  it("has to be given completely", () => {
    for (const missing of Object.keys(owner)) {
      expect(() => readPlatformOwner({ ...owner, [missing]: undefined }, "vyrondb.dev"), missing).toThrow(
        /together, or none of them/,
      );
    }
  });

  it("is checked by the same rules as a workspace created in the browser", () => {
    const bad = (change: Record<string, string>) => () =>
      readPlatformOwner({ ...owner, ...change }, "vyrondb.dev");
    expect(bad({ PLATFORM_WORKSPACE: "ab" })).toThrow(/PLATFORM_WORKSPACE "ab".*too short/);
    expect(bad({ PLATFORM_WORKSPACE: "acme corp" })).toThrow(/PLATFORM_WORKSPACE.*lower-case letters/);
    expect(bad({ PLATFORM_WORKSPACE: "admin" })).toThrow(/PLATFORM_WORKSPACE.*reserved/);
    expect(bad({ PLATFORM_OWNER_EMAIL: "not-an-email" })).toThrow(/^PLATFORM_OWNER_EMAIL: /);
    expect(bad({ PLATFORM_OWNER_PASSWORD: "short" })).toThrow(/^PLATFORM_OWNER_PASSWORD: .*10 characters/);
    expect(bad({ PLATFORM_WORKSPACE_NAME: "A" })).toThrow(/^PLATFORM_WORKSPACE_NAME: /);
  });

  it("accepts the example password on localhost only", () => {
    const example = { ...owner, PLATFORM_OWNER_PASSWORD: EXAMPLE_OWNER_PASSWORD };
    expect(readPlatformOwner(example, "localhost")).toMatchObject({ password: EXAMPLE_OWNER_PASSWORD });
    expect(() => readPlatformOwner(example, "vyrondb.dev")).toThrow(/only accepted on localhost/);
    // The error never repeats a password.
    try {
      readPlatformOwner(example, "vyrondb.dev");
    } catch (err) {
      expect((err as Error).message).not.toContain(EXAMPLE_OWNER_PASSWORD);
    }
  });
});

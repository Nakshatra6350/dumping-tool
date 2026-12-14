import { describe, expect, it } from "vitest";
import {
  WORKSPACE_SLUG_MAX,
  isWorkspaceSlug,
  suggestWorkspaceName,
  suggestWorkspaceSlug,
  workspaceSlugFromHost,
  workspaceSlugProblem,
  workspaceUrl,
} from "./workspace";

describe("workspace addresses", () => {
  it("accepts lower-case letters and digits joined by single hyphens", () => {
    for (const slug of ["acme", "acme-corp", "3m-india", "a1b", "x".repeat(WORKSPACE_SLUG_MAX)]) {
      expect(workspaceSlugProblem(slug), slug).toBeNull();
    }
  });

  it("says what is wrong with an address that cannot be used", () => {
    expect(workspaceSlugProblem("ab")).toBe("too_short");
    expect(workspaceSlugProblem("x".repeat(WORKSPACE_SLUG_MAX + 1))).toBe("too_long");
    for (const slug of ["Acme", "acme corp", "acme_corp", "-acme", "acme-", "ac--me", "acme.corp", "äcme"]) {
      expect(workspaceSlugProblem(slug), slug).toBe("invalid");
    }
    // Punycode would let one address imitate another.
    expect(workspaceSlugProblem("xn--acme")).toBe("invalid");
    for (const slug of ["www", "api", "admin", "vyron", "platform"]) {
      expect(workspaceSlugProblem(slug), slug).toBe("reserved");
    }
  });

  it("only treats text as an address", () => {
    expect(isWorkspaceSlug("acme")).toBe(true);
    for (const value of [undefined, null, 42, ["acme"], ""]) expect(isWorkspaceSlug(value)).toBe(false);
  });

  it("suggests a usable address from a workspace name", () => {
    expect(suggestWorkspaceSlug("Acme Corp.")).toBe("acme-corp");
    expect(suggestWorkspaceSlug("  Crème & Brûlée  ")).toBe("creme-brulee");
    expect(suggestWorkspaceSlug("नमस्ते")).toBe("");
    const long = suggestWorkspaceSlug("An Extraordinarily Long Company Name Limited");
    expect(long.length).toBeLessThanOrEqual(WORKSPACE_SLUG_MAX);
    expect(workspaceSlugProblem(long)).toBeNull();
  });

  it("suggests a name from an address", () => {
    expect(suggestWorkspaceName("acme")).toBe("Acme");
    expect(suggestWorkspaceName("acme-corp")).toBe("Acme Corp");
    expect(suggestWorkspaceName("3m-india")).toBe("3m India");
  });
});

describe("workspace addresses and host names", () => {
  it("reads the workspace from the first part of the host name", () => {
    expect(workspaceSlugFromHost("acme.vyrondb.dev", "vyrondb.dev")).toBe("acme");
    expect(workspaceSlugFromHost("ACME.VYRONDB.DEV.", "vyrondb.dev")).toBe("acme");
    expect(workspaceSlugFromHost("acme.localhost", "localhost")).toBe("acme");
    expect(workspaceSlugFromHost("acme.backups.example.com", "backups.example.com")).toBe("acme");
  });

  it("finds no workspace on the front page, a reserved name or another site", () => {
    expect(workspaceSlugFromHost("vyrondb.dev", "vyrondb.dev")).toBeNull();
    expect(workspaceSlugFromHost("localhost", "localhost")).toBeNull();
    expect(workspaceSlugFromHost("www.vyrondb.dev", "vyrondb.dev")).toBeNull();
    expect(workspaceSlugFromHost("a.b.vyrondb.dev", "vyrondb.dev")).toBeNull();
    expect(workspaceSlugFromHost("acme.evil.example", "vyrondb.dev")).toBeNull();
    expect(workspaceSlugFromHost("acmevyrondb.dev", "vyrondb.dev")).toBeNull();
    expect(workspaceSlugFromHost("127.0.0.1", "localhost")).toBeNull();
    expect(workspaceSlugFromHost("acme.vyrondb.dev", "")).toBeNull();
  });

  it("builds a workspace's web address, keeping the scheme and port", () => {
    expect(workspaceUrl("https://vyrondb.dev", "acme")).toBe("https://acme.vyrondb.dev");
    expect(workspaceUrl("http://localhost:5173", "acme")).toBe("http://acme.localhost:5173");
    expect(workspaceUrl("https://vyrondb.dev/", "acme-corp")).toBe("https://acme-corp.vyrondb.dev");
  });

  it("round-trips: the address it builds is the address it reads", () => {
    for (const base of ["https://vyrondb.dev", "http://localhost:5173"]) {
      const url = new URL(workspaceUrl(base, "acme"));
      expect(workspaceSlugFromHost(url.hostname, new URL(base).hostname)).toBe("acme");
    }
  });
});

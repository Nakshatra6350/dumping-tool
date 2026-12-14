import { describe, expect, it } from "vitest";
import { AppError } from "../errors";
import { requestedWorkspace } from "./address";
import { tenantDbName, tenantDbUser } from "./naming";

const code = (run: () => unknown): string => {
  try {
    run();
  } catch (err) {
    return err instanceof AppError ? err.code : `unexpected: ${String(err)}`;
  }
  return "no error";
};

describe("which workspace a request is for", () => {
  it("is the one named in the X-Tenant header", () => {
    expect(requestedWorkspace({ header: "acme", hostname: "127.0.0.1" }, "vyrondb.dev")).toBe("acme");
    expect(requestedWorkspace({ header: " ACME ", hostname: undefined }, "vyrondb.dev")).toBe("acme");
    // A proxy that replaces the host name does not stop the app working.
    expect(requestedWorkspace({ header: "acme", hostname: "backend" }, "vyrondb.dev")).toBe("acme");
  });

  it("falls back to the host the request was sent to, for links that cannot carry a header", () => {
    expect(requestedWorkspace({ header: undefined, hostname: "acme.vyrondb.dev" }, "vyrondb.dev")).toBe(
      "acme",
    );
    expect(requestedWorkspace({ header: undefined, hostname: "acme.localhost" }, "localhost")).toBe("acme");
  });

  it("is none on the front page", () => {
    expect(requestedWorkspace({ header: undefined, hostname: "vyrondb.dev" }, "vyrondb.dev")).toBeNull();
    expect(requestedWorkspace({ header: undefined, hostname: "www.vyrondb.dev" }, "vyrondb.dev")).toBeNull();
    expect(requestedWorkspace({ header: undefined, hostname: undefined }, "vyrondb.dev")).toBeNull();
  });

  it("accepts a header that agrees with the host, and refuses one that does not", () => {
    expect(requestedWorkspace({ header: "acme", hostname: "acme.vyrondb.dev" }, "vyrondb.dev")).toBe("acme");
    expect(
      code(() => requestedWorkspace({ header: "globex", hostname: "acme.vyrondb.dev" }, "vyrondb.dev")),
    ).toBe("workspace_mismatch");
  });

  it("refuses a header that is not a workspace address", () => {
    for (const header of ["", "a", "acme corp", "../etc", "acme;drop", "www", "x".repeat(64)]) {
      expect(
        code(() => requestedWorkspace({ header, hostname: "vyrondb.dev" }, "vyrondb.dev")),
        header,
      ).toBe("invalid_workspace");
    }
  });
});

describe("database names", () => {
  it("names a workspace's database and MySQL user after its address", () => {
    expect(tenantDbName("vyron_t_", "acme")).toBe("vyron_t_acme");
    expect(tenantDbName("vyron_t_", "acme-corp")).toBe("vyron_t_acme_corp");
    expect(tenantDbUser("vyron_t_acme")).toBe("vyron_t_acme");
  });

  it("keeps a long MySQL user name within 32 characters, unique and repeatable", () => {
    const one = tenantDbUser(tenantDbName("vyrontest_abcdefgh_", "a-rather-long-workspace-address"));
    const two = tenantDbUser(tenantDbName("vyrontest_abcdefgh_", "a-rather-long-workspace-addresz"));
    expect(one).toHaveLength(32);
    expect(two).toHaveLength(32);
    expect(one).not.toBe(two);
    expect(one).toMatch(/^[a-z0-9_]+$/);
    expect(tenantDbUser(tenantDbName("vyrontest_abcdefgh_", "a-rather-long-workspace-address"))).toBe(one);
  });
});

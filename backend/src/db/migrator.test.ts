import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { MigrationError, clearMigrationCache, latestMigration, loadMigrations } from "./migrator";

const folders: string[] = [];

/** A throwaway migrations folder holding the given files in its `tenant` set. */
const folderWith = (files: Record<string, string>): string => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "vyron-migrations-"));
  folders.push(dir);
  mkdirSync(path.join(dir, "tenant", "meta"), { recursive: true });
  for (const [name, text] of Object.entries(files)) writeFileSync(path.join(dir, "tenant", name), text);
  return dir;
};

afterEach(() => {
  clearMigrationCache();
  for (const dir of folders.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("reading migration files", () => {
  it("returns them oldest first, whatever order the folder lists them in", () => {
    const dir = folderWith({
      "0002_add_restores.sql": "CREATE TABLE c (id int);",
      "0000_initial.sql": "CREATE TABLE a (id int);",
      "0001_add_backups.sql": "CREATE TABLE b (id int);",
    });
    expect(loadMigrations(dir, "tenant").map((m) => m.name)).toEqual([
      "0000_initial",
      "0001_add_backups",
      "0002_add_restores",
    ]);
    expect(latestMigration(dir, "tenant")).toBe("0002_add_restores");
  });

  it("only treats NNNN_name.sql as a migration", () => {
    const dir = folderWith({
      "0000_initial.sql": "CREATE TABLE a (id int);",
      "README.md": "notes",
      "notes.sql": "SELECT 1;",
      "1_short_number.sql": "SELECT 1;",
      "0001_Capital_Letters.sql": "SELECT 1;",
    });
    writeFileSync(path.join(dir, "tenant", "meta", "_journal.json"), "{}");
    expect(loadMigrations(dir, "tenant").map((m) => m.name)).toEqual(["0000_initial"]);
  });

  it("splits a file into statements at the generator's markers", () => {
    const dir = folderWith({
      "0000_initial.sql":
        "CREATE TABLE a (id int);\n--> statement-breakpoint\nCREATE TABLE b (id int);--> statement-breakpoint\nCREATE INDEX i ON a (id);\n",
    });
    expect(loadMigrations(dir, "tenant")[0]!.statements).toEqual([
      "CREATE TABLE a (id int);",
      "CREATE TABLE b (id int);",
      "CREATE INDEX i ON a (id);",
    ]);
  });

  it("gives a file the same checksum on Windows and Linux, and a different one if a character changes", () => {
    const sql = "CREATE TABLE a (\n  id int\n);\n";
    const unix = loadMigrations(folderWith({ "0000_initial.sql": sql }), "tenant")[0]!.checksum;
    const windows = loadMigrations(
      folderWith({ "0000_initial.sql": sql.replace(/\n/g, "\r\n") }),
      "tenant",
    )[0]!.checksum;
    const edited = loadMigrations(
      folderWith({ "0000_initial.sql": sql.replace("int", "bigint") }),
      "tenant",
    )[0]!.checksum;
    expect(unix).toMatch(/^[0-9a-f]{64}$/);
    expect(windows).toBe(unix);
    expect(edited).not.toBe(unix);
  });

  it("refuses two migrations with the same number, which would have no defined order", () => {
    const dir = folderWith({ "0001_add_backups.sql": "SELECT 1;", "0001_add_restores.sql": "SELECT 1;" });
    expect(() => loadMigrations(dir, "tenant")).toThrow(MigrationError);
  });

  it("says clearly when the folder is missing", () => {
    expect(() => loadMigrations(path.join(os.tmpdir(), "vyron-no-such-folder"), "tenant")).toThrow(
      /Migrations folder not found/,
    );
  });
});

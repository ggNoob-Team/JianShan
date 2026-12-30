import { createTempDirSync, removeTempDirSync } from "../../../test-utils/temp-dir.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  DatabaseClosedError,
  DatabaseOpenError,
  openDaemonDatabase,
  type DaemonDatabase,
  type SchemaModule,
  type WriteSql,
} from "./daemon-database.js";

const homes: string[] = [];

function createDatabasePath(): string {
  const home = createTempDirSync("paseo-daemon-database-upstream-as-wave228-", {
    cleanup: "manual",
  });
  homes.push(home);
  return join(home, "paseo.db");
}

function schema(name: string): SchemaModule {
  return {
    name,
    migrations: [
      {
        up: (sql) =>
          sql.exec("CREATE TABLE wave228_items (id INTEGER PRIMARY KEY, value TEXT NOT NULL)"),
      },
    ],
  };
}

function insert(sql: WriteSql, value: string): void {
  sql.run("INSERT INTO wave228_items (value) VALUES (?)", value);
}

function openDatabase(
  path: string,
  modules: readonly SchemaModule[] = [schema("wave228")],
): DaemonDatabase {
  return openDaemonDatabase({ path, modules, logger: createTestLogger() });
}

afterEach(() => {
  for (const home of homes.splice(0).toReversed()) removeTempDirSync(home);
});

describe("daemon database transaction lifecycle", () => {
  test("rolls back an asynchronous callback and remains usable for a later synchronous write", () => {
    const database = openDatabase(createDatabasePath());

    const asynchronousWrite = async (sql: WriteSql): Promise<string> => {
      insert(sql, "rolled back");
      return "not allowed";
    };
    expect(() => database.write(asynchronousWrite)).toThrow(
      "A database transaction callback must be synchronous",
    );
    expect(database.read((sql) => sql.all("SELECT value FROM wave228_items"))).toEqual([]);

    database.write((sql) => insert(sql, "recovered"));
    expect(database.read((sql) => sql.all("SELECT value FROM wave228_items"))).toEqual([
      { value: "recovered" },
    ]);
  });

  test("closes outstanding iterators at transaction boundaries and rejects every later operation", () => {
    const database = openDatabase(createDatabasePath());
    database.write((sql) => {
      insert(sql, "one");
      insert(sql, "two");
    });

    const iterator = database.read((sql) =>
      sql.iterate<{ value: string }>("SELECT value FROM wave228_items ORDER BY id"),
    );
    expect(() => [...iterator]).toThrow("A database handle was used after its transaction ended");

    const closeInsideTransaction = () => database.read(() => database.close());
    expect(closeInsideTransaction).toThrow("Cannot close the database inside a transaction");
    expect(database.read((sql) => sql.all("SELECT value FROM wave228_items ORDER BY id"))).toEqual([
      { value: "one" },
      { value: "two" },
    ]);

    database.close();
    database.close();
    const readAfterClose = () => database.read((sql) => sql.all("SELECT 1"));
    const writeAfterClose = () => database.write((sql) => sql.run("SELECT 1"));
    expect(readAfterClose).toThrow(DatabaseClosedError);
    expect(writeAfterClose).toThrow(DatabaseClosedError);
  });

  test("rolls back a failed migration, releases the file, and allows a clean retry", () => {
    const databasePath = createDatabasePath();
    const failing: SchemaModule = {
      name: "wave228-failing",
      migrations: [
        {
          up: (sql) => {
            sql.exec("CREATE TABLE wave228_partial (value TEXT NOT NULL)");
            throw new Error("synthetic migration failure");
          },
        },
      ],
    };

    expect(() => openDatabase(databasePath, [failing])).toThrow(DatabaseOpenError);
    const recovered = openDatabase(databasePath);
    expect(
      recovered.read((sql) =>
        sql.all<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'wave228_partial'",
        ),
      ),
    ).toEqual([]);
    recovered.write((sql) => insert(sql, "after migration failure"));
    expect(recovered.read((sql) => sql.all("SELECT value FROM wave228_items"))).toEqual([
      { value: "after migration failure" },
    ]);
  });
});

/** Just enough of D1 for the tests, over SQLite in memory. */
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";

export function memoryD1(schema = fs.readFileSync(path.join(__dirname, "..", "schema.sql"), "utf8")): D1Database {
  const db = new Database(":memory:");
  db.exec(schema);
  const statement = (sql: string, args: unknown[] = []): any => ({
    bind: (...a: unknown[]) => statement(sql, a),
    first: async <T>() => (db.prepare(sql).get(...(args as any[])) as T) ?? null,
    all: async <T>() => ({ results: db.prepare(sql).all(...(args as any[])) as T[], success: true }),
    run: async () => { const r = db.prepare(sql).run(...(args as any[])); return { success: true, meta: { changes: r.changes } }; },
    _exec: () => db.prepare(sql).run(...(args as any[])),
  });
  return {
    prepare: (sql: string) => statement(sql),
    batch: async (stmts: any[]) => db.transaction(() => stmts.map(s => s._exec()))(),
  } as unknown as D1Database;
}

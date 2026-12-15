// Minimal Node 24 SQLite API used by this domain while @types/node remains on 20.
declare module 'node:sqlite' {
  type SqlValue = string | number | null;
  interface StatementSync {
    run(...args: SqlValue[]): { lastInsertRowid: number | bigint; changes: number | bigint };
    all(...args: SqlValue[]): Record<string, SqlValue>[];
    get(...args: SqlValue[]): Record<string, SqlValue> | undefined;
  }
  export class DatabaseSync {
    constructor(path: string);
    exec(sql: string): void;
    prepare(sql: string): StatementSync;
    close(): void;
  }
}

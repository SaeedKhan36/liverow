export type Sql = [string, ...(string | number | null)[]];
export type Row = Record<string, unknown>;
export type Rows = { results: Row[] };
export type Change = { topic: string; version: number };
export type Commit = {
  user: string;
  id: string;
  expires: number;
  fingerprint: string;
  result: unknown;
  guards: Sql[];
  writes: Sql[];
};
export class Failure extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export interface Store {
  clockStatement(topic: string): Sql;
  limited(sql: Sql, limit: number): Sql;
  snapshot(statements: Sql[]): Promise<{ sets: Rows[]; rowsRead?: number }>;
  commit(input: Commit): Promise<{ result: unknown; changes: Change[] }>;
  clock(
    topic: string,
  ): Promise<{ version: number; acked: number; epoch: string } | null>;
  acknowledge(topic: string, epoch: string, version: number): Promise<void>;
  pending(after: string | null): Promise<Change[]>;
  cleanup(): Promise<void>;
}

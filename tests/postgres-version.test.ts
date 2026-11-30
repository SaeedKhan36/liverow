import { expect, test } from "vitest";
import { check } from "../packages/cli/postgres";

test.runIf(process.env.LIVEROW_TEST_POSTGRES_12)(
  "reports PostgreSQL 12 before checking installed tracking tables",
  async () => {
    await expect(check({})).rejects.toThrow(/requires PostgreSQL 13 or newer.*12\./);
  },
);

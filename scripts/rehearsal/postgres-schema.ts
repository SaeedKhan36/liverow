export const rules = {
  liverow_rehearsal: { key: "id", topics: ["rehearsal:{id}"] },
};

export const createTable = `
  CREATE TABLE liverow_rehearsal (
    id uuid PRIMARY KEY,
    value integer NOT NULL DEFAULT 0 CHECK (value >= 0),
    reader boolean NOT NULL DEFAULT true
  );
`;

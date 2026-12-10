import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import postgres from "postgres";
import { estateSql, jsonbSql } from "../src/lib/storage/postgres.ts";
import { emptyDatabaseState } from "../src/lib/storage/defaults.ts";

function validateSnapshot(data) {
  if (!data || typeof data !== "object" || Array.isArray(data) ||
      Object.keys(emptyDatabaseState).some(key => key in data && !Array.isArray(data[key]))) {
    throw new Error("Invalid estate snapshot.");
  }
}

export function importEstateSnapshot(data) {
  validateSnapshot(data);

  const schema = readFileSync(new URL("../prisma/estate-storage.sql", import.meta.url), "utf8");
  const payload = jsonbSql(data);
  const verified = estateSql(`
  BEGIN;
  ${schema}
  INSERT INTO public.estate_state (payload) VALUES (${payload}) ON CONFLICT DO NOTHING;
  SELECT (payload = ${payload})::int FROM public.estate_state WHERE singleton;
  COMMIT;
  `);
  if (verified !== "1") {
    throw new Error("PostgreSQL already contains different estate records. Existing data was preserved.");
  }
}

export async function importEstateSnapshotAsync(data) {
  validateSnapshot(data);

  const uri = process.env.DATABASE_URL;
  if (!uri || !/^postgres(?:ql)?:\/\//u.test(uri)) {
    throw new Error("Set DATABASE_URL to the PostgreSQL connection URI.");
  }

  const schema = readFileSync(new URL("../prisma/estate-storage.sql", import.meta.url), "utf8");
  const sql = postgres(uri, { max: 1, connect_timeout: 5 });
  try {
    const verified = await sql.begin(async (tx) => {
      await tx.unsafe(schema);
      await tx`INSERT INTO public.estate_state (payload) VALUES (${tx.json(data)}) ON CONFLICT DO NOTHING`;
      const rows = await tx`SELECT (payload = ${tx.json(data)})::int AS matched FROM public.estate_state WHERE singleton`;
      return rows[0]?.matched;
    });
    if (verified !== 1) {
      throw new Error("PostgreSQL already contains different estate records. Existing data was preserved.");
    }
  } finally {
    await sql.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const source = process.argv[2] || "data/estate-storage.json";
  const data = JSON.parse(readFileSync(source, "utf8").replace(/^\uFEFF/u, ""));
  await importEstateSnapshotAsync(data);
  console.log("PostgreSQL contains an exact JSONB match of the source snapshot.");
}

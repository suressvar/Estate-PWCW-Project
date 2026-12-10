import postgres from "postgres";
import { restartStoppedLocalDatabase } from "./postgres";

let pool: ReturnType<typeof postgres> | undefined;

function getDatabaseUrl(): string {
  const uri = process.env.DATABASE_URL;
  if (!uri || !/^postgres(?:ql)?:\/\//u.test(uri)) {
    throw new Error("Set DATABASE_URL to the PostgreSQL connection URI.");
  }
  return uri;
}

export function getEstatePool() {
  const uri = getDatabaseUrl();
  pool ??= postgres(uri, {
    max: 10,
    connect_timeout: 5,
    idle_timeout: 30,
    connection: { statement_timeout: 15000 },
  });
  return pool;
}

function mapPoolError(error: unknown, uri: string): Error {
  const err = error as { code?: string; message?: string };
  const code = err?.code || "";
  const message = err?.message || "";
  if (code === "28P01" || /password authentication failed|no password supplied|role .* does not exist/i.test(message)) {
    return new Error("PostgreSQL rejected the configured login. Check the credentials in DATABASE_URL.");
  }
  if (code === "42P01") {
    return new Error("PostgreSQL storage tables are missing. Run the estate migration against the configured database.");
  }
  if (code === "42501") {
    return new Error("The configured PostgreSQL account lacks access to the estate database objects.");
  }
  if (code === "ETIMEDOUT" || /timeout/i.test(message)) {
    return new Error("PostgreSQL timed out. Check database availability before retrying.");
  }
  if (code === "ECONNREFUSED") {
    if (restartStoppedLocalDatabase(new URL(uri), "connection refused")) {
      return new Error("Local PostgreSQL stopped. The app is attempting to restart it. Retry in a few seconds.");
    }
    return new Error("Cannot connect to PostgreSQL. Start the database and check the host and port in DATABASE_URL.");
  }
  return error instanceof Error ? error : new Error("PostgreSQL could not complete the request.");
}

export async function queryEstate(statement: string, parameters: (string | boolean | number)[] = []) {
  const uri = getDatabaseUrl();
  const sql = getEstatePool();
  try {
    const rows = await sql.unsafe<{ value: string }[]>(statement, parameters);
    return rows[0]?.value;
  } catch (error) {
    throw mapPoolError(error, uri);
  }
}

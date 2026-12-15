import { readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import postgres from "postgres";

async function ensureDatabaseReady() {
  const uri = process.env.DATABASE_URL;
  if (!uri || !/^postgres(?:ql)?:\/\//u.test(uri) || process.env.ESTATE_AUTO_INIT_DB === "false") {
    return;
  }

  const schema = readFileSync(new URL("../prisma/estate-storage.sql", import.meta.url), "utf8");
  const maxAttempts = 15;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const sql = postgres(uri, { max: 1, connect_timeout: 5 });
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(schema);
        await tx`INSERT INTO public.estate_state (payload) VALUES (${tx.json({})}) ON CONFLICT DO NOTHING`;
      });
      await sql.end();
      console.log("PostgreSQL schema and singleton estate record verified.");
      return;
    } catch (error) {
      await sql.end().catch(() => {});
      const message = error instanceof Error ? error.message : String(error);
      if (attempt === maxAttempts) {
        console.error(`PostgreSQL initialization failed after ${maxAttempts} attempts: ${message}`);
        process.exit(1);
      }
      console.warn(`Waiting for PostgreSQL (attempt ${attempt}/${maxAttempts}): ${message}`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

await ensureDatabaseReady();

if (process.argv.includes("--migrate-only")) {
  process.exit(0);
}

const port = process.env.PORT || "3000";
const child = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "--hostname", "0.0.0.0", "--port", port],
  { stdio: "inherit" }
);

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => child.kill(signal));
}

child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  process.exit(code ?? 0);
});

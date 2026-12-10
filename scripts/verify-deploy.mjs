import { spawnSync } from "node:child_process";

const npmCmd = process.platform === "win32" ? "npm.cmd" : "npm";
const npxCmd = process.platform === "win32" ? "npx.cmd" : "npx";

function run(command, args, label) {
  console.log(`\n==> ${label}`);
  const result = spawnSync(command, args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (result.status !== 0) {
    throw new Error(`${label} failed with exit code ${result.status ?? 1}.`);
  }
}

run(npmCmd, ["run", "lint"], "ESLint");
run(npxCmd, ["tsc", "--noEmit"], "TypeScript typecheck");
run(npmCmd, ["run", "build"], "Next.js production build");
run(npmCmd, ["test"], "Vitest unit suite");

const dockerCheck = spawnSync("docker", ["compose", "version"], {
  stdio: "ignore",
  shell: process.platform === "win32",
});
if (dockerCheck.status === 0) {
  run("docker", ["compose", "config", "-q"], "Docker Compose config validation");
} else {
  console.log("\n==> Skipping Docker Compose config validation (docker compose not installed in this environment).");
}

console.log("\nAll deployment verification gates passed.");

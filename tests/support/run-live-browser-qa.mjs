import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, rmdir, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

// Run with node --env-file=.env.local. Secrets and generated credentials never
// enter command arguments, generated configuration, or retained test reports.
const workspace = path.resolve(fileURLToPath(new URL("../..", import.meta.url)));
const output = path.join(workspace, "playwright", ".cache", "full-e2e");
const reportPath = path.resolve(process.env.QA_EVIDENCE_DIR || path.join(workspace, "test-results", "live-browser"), "critical-flow-results.json");
const defaultFiles = [
  "studyhub.spec.ts",
  "authenticated-journey.spec.ts",
  "v3-complete-learning.spec.ts",
  "batch-import.spec.ts",
];
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function optionsFrom(argv) {
  const options = { baseURL: "http://127.0.0.1:3041", testFiles: defaultFiles };
  for (const argument of argv) {
    if (argument.startsWith("--base-url=")) options.baseURL = argument.slice("--base-url=".length);
    else if (argument.startsWith("--testfiles=")) options.testFiles = argument.slice("--testfiles=".length).split(",");
    else throw new Error("Unsupported QA argument. Use --base-url= or --testfiles=file.spec.ts,...");
  }
  const url = new URL(options.baseURL);
  if (url.protocol !== "http:" || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Live browser QA is restricted to a local production server.");
  }
  options.baseURL = url.origin;
  if (!options.testFiles.length || options.testFiles.some((file) => !/^[a-z0-9-]+\.spec\.ts$/.test(file))) {
    throw new Error("Test files must be explicit filenames inside tests/e2e.");
  }
  return options;
}

function redact(value, protectedValues) {
  let result = String(value);
  for (const secret of protectedValues) {
    if (secret) result = result.replaceAll(secret, "[redacted]");
  }
  return result;
}

async function verifyIdentity(admin, account, runId) {
  if (!uuidPattern.test(account.id) || !uuidPattern.test(runId)
      || account.email !== `live-qa-${runId}-${account.slot.toLowerCase()}@studyhub.local`) {
    throw new Error("Refused QA cleanup: invalid locally created identity.");
  }
  const { data, error } = await admin.auth.admin.getUserById(account.id);
  if (error || data.user?.id !== account.id || data.user.email !== account.email
      || data.user.user_metadata?.studyhub_live_browser_qa !== runId
      || data.user.user_metadata?.studyhub_live_browser_slot !== account.slot) {
    throw new Error(`Refused QA cleanup: account ${account.slot} identity verification failed.`);
  }
}

async function storagePaths(admin, bucketName, rootPrefix) {
  const bucket = admin.storage.from(bucketName);
  const result = [];
  async function visit(prefix, depth) {
    if (depth > 8 || (prefix !== rootPrefix && !prefix.startsWith(`${rootPrefix}/`))) {
      throw new Error("Refused QA cleanup: storage prefix escaped its disposable account.");
    }
    for (let offset = 0; ; offset += 100) {
      const { data, error } = await bucket.list(prefix, {
        limit: 100, offset, sortBy: { column: "name", order: "asc" },
      });
      if (error || !data) throw new Error("Could not list disposable account storage for cleanup.");
      for (const item of data) {
        if (!item.name || /[/\\\u0000-\u001f]/.test(item.name) || [".", ".."].includes(item.name)) {
          throw new Error("Refused QA cleanup: unsafe storage object name.");
        }
        const objectPath = `${prefix}/${item.name}`;
        if (!objectPath.startsWith(`${rootPrefix}/`)) throw new Error("Refused out-of-scope storage cleanup.");
        if (item.id === null) await visit(objectPath, depth + 1);
        else result.push(objectPath);
        if (result.length > 10_000) throw new Error("Disposable QA storage exceeded the bounded cleanup inventory.");
      }
      if (data.length < 100) break;
    }
  }
  await visit(rootPrefix, 0);
  return result;
}

async function cleanupAccount(admin, account, runId) {
  await verifyIdentity(admin, account, runId);
  let removedObjects = 0;
  // Existing image/audio/import code writes only these owner-scoped roots.
  for (const [bucketName, prefix] of [
    ["study-media", account.id],
    ["study-media", `avatars/${account.id}`],
    ["study-temp", account.id],
  ]) {
    const paths = await storagePaths(admin, bucketName, prefix);
    for (let index = 0; index < paths.length; index += 100) {
      // Recheck the exact identity immediately before every storage mutation.
      await verifyIdentity(admin, account, runId);
      const { error } = await admin.storage.from(bucketName).remove(paths.slice(index, index + 100));
      if (error) throw new Error(`Disposable QA account ${account.slot} storage cleanup failed.`);
      removedObjects += Math.min(100, paths.length - index);
    }
    if ((await storagePaths(admin, bucketName, prefix)).length !== 0) {
      throw new Error(`Disposable QA account ${account.slot} storage cleanup was incomplete.`);
    }
  }
  await verifyIdentity(admin, account, runId);
  const deleted = await admin.auth.admin.deleteUser(account.id);
  if (deleted.error) throw new Error(`Disposable QA account ${account.slot} deletion failed.`);
  const remaining = await admin.auth.admin.getUserById(account.id);
  if (remaining.data?.user || !remaining.error || remaining.error.status !== 404) {
    throw new Error(`Disposable QA account ${account.slot} deletion could not be verified.`);
  }
  return { slot: account.slot, userId: account.id, removedObjects, deleted: true };
}

const reporterSource = String.raw`
import { writeFileSync } from "node:fs";
const values = ["E2E_USER_A_EMAIL", "E2E_USER_A_PASSWORD", "E2E_USER_B_EMAIL", "E2E_USER_B_PASSWORD"]
  .map((key) => process.env[key]).filter(Boolean);
function clean(value) {
  let text = String(value);
  for (const value of values) text = text.replaceAll(value, "[redacted]");
  return text;
}
export default class SafeReporter {
  results = [];
  onTestEnd(test, result) {
    const item = {
      title: clean(test.titlePath().filter(Boolean).join(" > ")),
      file: test.location.file.replaceAll("\\", "/").split("/tests/e2e/").pop(),
      line: test.location.line,
      expectedStatus: test.expectedStatus,
      status: result.status,
      durationMs: result.duration,
      errors: result.errors.map((error) => clean(error.message || error.value || "Unknown test failure")),
    };
    this.results.push(item);
    writeFileSync(process.env.QA_SAFE_REPORT_PATH,
      JSON.stringify({ status: "running", tests: this.results }, null, 2) + "\n");
    process.stdout.write(item.status.toUpperCase() + " " + item.title + "\n");
    for (const error of item.errors) process.stderr.write(error + "\n");
  }
  onStdOut(chunk) { process.stdout.write(clean(chunk)); }
  onStdErr(chunk) { process.stderr.write(clean(chunk)); }
  onError(error) { process.stderr.write(clean(error.message || error.value || "Browser runner error") + "\n"); }
  onEnd(result) {
    writeFileSync(process.env.QA_SAFE_REPORT_PATH,
      JSON.stringify({ status: result.status, durationMs: result.duration, tests: this.results }, null, 2) + "\n");
  }
}
`;

async function main() {
  const options = optionsFrom(process.argv.slice(2));
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const secret = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !secret) throw new Error("Load existing server Supabase configuration with node --env-file=.env.local.");
  for (const file of options.testFiles) await readFile(path.join(workspace, "tests", "e2e", file));
  const health = await fetch(`${options.baseURL}/api/health`, { signal: AbortSignal.timeout(10_000) });
  if (!health.ok) throw new Error("The local production server health check failed.");

  const admin = createClient(url, secret, { auth: { autoRefreshToken: false, persistSession: false } });
  const runId = randomUUID();
  const accounts = [];
  const protectedValues = [secret];
  const startedAt = new Date().toISOString();
  const summary = { runId, startedAt, baseURL: options.baseURL, testFiles: options.testFiles,
    status: "not_started", exitCode: null, cleanup: [], errors: [] };
  let configDirectory;
  let child;
  let interrupted = false;
  const interrupt = () => { interrupted = true; child?.kill("SIGTERM"); };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);

  try {
    for (const slot of ["A", "B"]) {
      const email = `live-qa-${runId}-${slot.toLowerCase()}@studyhub.local`;
      const password = `ShLive!${randomUUID()}a9`;
      protectedValues.push(email, password);
      const created = await admin.auth.admin.createUser({
        email, password, email_confirm: true,
        user_metadata: { display_name: `Browser QA ${slot}`, studyhub_live_browser_qa: runId, studyhub_live_browser_slot: slot },
      });
      if (created.error || !created.data.user || !uuidPattern.test(created.data.user.id)
          || created.data.user.email !== email || created.data.user.user_metadata?.studyhub_live_browser_qa !== runId) {
        throw new Error(`Could not provision a verified disposable account ${slot}.`);
      }
      const account = { slot, id: created.data.user.id, email, password };
      accounts.push(account);
      await verifyIdentity(admin, account, runId);
    }
    if (accounts[0].id === accounts[1].id) throw new Error("Disposable account identities were not distinct.");

    await mkdir(output, { recursive: true });
    configDirectory = await mkdtemp(path.join(os.tmpdir(), "studyhub-live-browser-qa-"));
    const configPath = path.join(configDirectory, "playwright.config.mjs");
    const reporterPath = path.join(configDirectory, "safe-reporter.mjs");
    const browserReportPath = path.join(output, "safe-results.json");
    await writeFile(reporterPath, reporterSource);
    await writeFile(configPath, `import base from ${JSON.stringify(pathToFileURL(path.join(workspace, "playwright.config.ts")).href)};
export default { ...base,
  testDir: ${JSON.stringify(path.join(workspace, "tests", "e2e"))},
  outputDir: ${JSON.stringify(output)},
  webServer: undefined, workers: 1, retries: 0, forbidOnly: true, preserveOutput: "never",
  reporter: [[${JSON.stringify(reporterPath)}]],
  use: { ...base.use, baseURL: process.env.PLAYWRIGHT_BASE_URL, trace: "off", screenshot: "off", video: "off" }
};
`);

    const env = { ...process.env, PLAYWRIGHT_BASE_URL: options.baseURL, PLAYWRIGHT_SKIP_WEBSERVER: "1",
      PLAYWRIGHT_EXPECT_PROD: "1", E2E_SUPABASE_READY: "1", QA_SAFE_REPORT_PATH: browserReportPath,
      QA_SCREENSHOT_DIR: "",
      E2E_USER_A_EMAIL: accounts[0].email, E2E_USER_A_PASSWORD: accounts[0].password,
      E2E_USER_B_EMAIL: accounts[1].email, E2E_USER_B_PASSWORD: accounts[1].password };
    // Test workers need only their disposable login. The server already owns its
    // admin configuration; do not pass admin credentials to browser workers.
    delete env.SUPABASE_SECRET_KEY;
    delete env.SUPABASE_SERVICE_ROLE_KEY;
    delete env.QA_DESIGN_ENGINEERING;
    delete env.PLAYWRIGHT_JSON_OUTPUT_NAME;
    delete env.PLAYWRIGHT_JSON_OUTPUT_DIR;
    delete env.PLAYWRIGHT_HTML_OUTPUT_DIR;
    summary.status = "running";
    console.log(`Running ${options.testFiles.length} browser suites with two verified disposable accounts.`);
    const exitCode = await new Promise((resolve, reject) => {
      child = spawn(process.execPath, [path.join(workspace, "node_modules", "@playwright", "test", "cli.js"),
        "test", ...options.testFiles, "--config", configPath, "--output", output, "--max-failures=1"], {
        cwd: workspace, env, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      });
      child.stdout.on("data", (chunk) => process.stdout.write(redact(chunk, protectedValues)));
      child.stderr.on("data", (chunk) => process.stderr.write(redact(chunk, protectedValues)));
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? 1));
    });
    summary.exitCode = exitCode;
    summary.status = interrupted ? "interrupted" : exitCode === 0 ? "passed" : "failed";
    try { summary.browser = JSON.parse(await readFile(browserReportPath, "utf8")); }
    catch { summary.errors.push("No sanitized browser result file was produced."); }
  } catch (error) {
    summary.status = interrupted ? "interrupted" : "failed";
    summary.exitCode = 1;
    summary.errors.push(redact(error instanceof Error ? error.message : error, protectedValues));
  } finally {
    for (const account of [...accounts].reverse()) {
      try { summary.cleanup.push(await cleanupAccount(admin, account, runId)); }
      catch (error) {
        summary.exitCode = 1;
        summary.status = "cleanup_failed";
        summary.cleanup.push({ slot: account.slot, userId: account.id, deleted: false });
        summary.errors.push(redact(error instanceof Error ? error.message : error, protectedValues));
      }
    }
    if (configDirectory) {
      await unlink(path.join(configDirectory, "playwright.config.mjs")).catch(() => {});
      await unlink(path.join(configDirectory, "safe-reporter.mjs")).catch(() => {});
      await rmdir(configDirectory).catch(() => {});
    }
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
    summary.finishedAt = new Date().toISOString();
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, redact(`${JSON.stringify(summary, null, 2)}\n`, protectedValues));
    console.log(`Browser QA ${summary.status}; verified account cleanup ${summary.cleanup.filter((entry) => entry.deleted).length}/${accounts.length}.`);
    for (const error of summary.errors) console.error(error);
    process.exitCode = summary.exitCode ?? 1;
  }
}

main().catch(() => {
  // Do not emit raw SDK errors, environment values, or login credentials.
  console.error("Browser QA could not start. Check the local server and required configuration.");
  process.exitCode = 1;
});

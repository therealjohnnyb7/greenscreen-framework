import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const origin = "http://127.0.0.1:8787";
const read = (file) => readFileSync(file, "utf8").trim();
const pass = read(".dev.vars").match(/^ADMIN_PASSWORD=(.+)$/m)?.[1];
const admin = "Basic " + Buffer.from("admin:" + pass).toString("base64");
const agent = "Bearer " + read(".local/agent.token");
const worker = "Bearer " + read(".local/worker.token");
const get = (path, authorization) => fetch(origin + path, { headers: { authorization } });
assert.equal((await fetch(origin + "/api/me")).status, 401);
assert.equal((await get("/", admin)).status, 200);
assert.equal((await get("/api/me", agent)).status, 200);
assert.equal((await get("/api/projects", worker)).status, 403);
assert.equal((await get("/api/projects", agent)).status, 200);
assert.equal(
  (
    await fetch(origin + "/api/projects", {
      method: "POST",
      headers: { authorization: admin, origin: "https://example.invalid" },
      body: "{}",
    })
  ).status,
  403,
);
console.log("Dashboard, agent access, render token isolation and origin checks passed.");

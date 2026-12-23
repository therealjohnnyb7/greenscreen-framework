import { randomBytes, createHash } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";

if (existsSync(".dev.vars")) {
  console.log("Keeping existing .dev.vars and credentials.");
} else {
  mkdirSync(".local", { recursive: true, mode: 0o700 });
  const save = (path, value) => writeFileSync(path, value + "\n", { flag: "wx", mode: 0o600 });
  const secret = () => randomBytes(32).toString("hex");
  const token = (role, prefix) => {
    const raw = prefix + secret();
    save(".local/" + role + ".token", raw);
    return "local-" + role + ":" + createHash("sha256").update(raw).digest("hex");
  };
  save(
    ".dev.vars",
    [
      "ADMIN_PASSWORD=" + secret(),
      "AGENT_TOKENS=" + token("agent", "gsa_"),
      "WORKER_TOKENS=" + token("worker", "gsw_"),
    ].join("\n"),
  );
  console.log("Local password saved in .dev.vars. Local tokens saved in .local/.");
}

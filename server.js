/**
 * BaseClaw Console — Lightweight dev server
 *
 * Serves the testing console static files.
 * The console connects to the BaseClaw API defined in index.html.
 */

import express from "express";
import { execFile } from "node:child_process";
import path from "path";
import { promisify } from "node:util";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 5173;
const execFileAsync = promisify(execFile);

const app = express();

async function gitOutput(args, cwd) {
    try {
        const { stdout } = await execFileAsync("git", args, { cwd });
        return stdout.trim();
    } catch {
        return "";
    }
}

async function resolveRepoMeta(startDir) {
    const superproject = await gitOutput(["rev-parse", "--show-superproject-working-tree"], startDir);
    const repoRoot = superproject || await gitOutput(["rev-parse", "--show-toplevel"], startDir);
    const branch = repoRoot ? await gitOutput(["rev-parse", "--abbrev-ref", "HEAD"], repoRoot) : "";
    const fallback = repoRoot ? await gitOutput(["describe", "--always", "--dirty"], repoRoot) : "";

    return {
        branch: branch && branch !== "HEAD" ? branch : fallback,
        repoRoot,
    };
}

app.get("/__console_meta", async (_req, res) => {
    const meta = await resolveRepoMeta(__dirname);
    res.json(meta);
});

app.use(express.static(__dirname));

app.listen(PORT, () => {
    console.log(`\n🖥️  BaseClaw Testing Console`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   http://localhost:${PORT}\n`);
});

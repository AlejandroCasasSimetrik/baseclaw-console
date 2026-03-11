/**
 * BaseClaw Console — Lightweight dev server
 *
 * Serves the testing console static files.
 * The console connects to the BaseClaw API defined in index.html.
 */

import express from "express";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = process.env.PORT || 5173;

const app = express();
app.use(express.static(__dirname));

app.listen(PORT, () => {
    console.log(`\n🖥️  BaseClaw Testing Console`);
    console.log(`━━━━━━━━━━━━━━━━━━━━━━━━━━━`);
    console.log(`   http://localhost:${PORT}\n`);
});

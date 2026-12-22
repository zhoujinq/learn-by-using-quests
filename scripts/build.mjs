// Inline src/core.js into src/template.html -> index.html (no dependencies).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tpl = fs.readFileSync(path.join(root, "src/template.html"), "utf8");
const core = fs.readFileSync(path.join(root, "src/core.js"), "utf8");
if (/<\/script/i.test(core)) throw new Error("core.js must not contain </script");
fs.writeFileSync(path.join(root, "index.html"), tpl.replace("/*__CORE__*/", () => core.trim()));
console.log("built index.html");

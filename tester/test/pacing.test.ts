/** How fast a website may be tested (pacing.ts). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CAREFUL_PAUSE_SEC, isCareful, markCareful, needsCare, paceFor, SAFE_PAUSE_SEC } from "../src/pacing";

let failures = 0;
function check(name: string, ok: boolean) {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}`);
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const careful = { together: false, pauseSec: CAREFUL_PAUSE_SEC };

check("safe mode: both devices at once, short pause", same(paceFor({ safe: true, careful: false }, {}), { together: true, pauseSec: SAFE_PAUSE_SEC }));
check("a real submit keeps the careful pace", same(paceFor({ safe: false, careful: false }, {}), careful));
check("a website that blocked us keeps the careful pace", same(paceFor({ safe: true, careful: true }, {}), careful));
check("settings in .env.local win", same(paceFor({ safe: true, careful: false }, { FUNNEL_PARALLEL_DEVICES: "false", FUNNEL_SITE_PAUSE_SEC: "0" }), { together: false, pauseSec: 0 }));
check("an empty or wrong setting uses the default", same(paceFor({ safe: false, careful: false }, { FUNNEL_PARALLEL_DEVICES: "", FUNNEL_SITE_PAUSE_SEC: "soon" }), careful));
check("a firewall or a dead website asks for care", needsCare("Blocked by the site's firewall (Cloudflare)") && needsCare("Walk crashed: Error: Site not reachable: https://a.test"));
check("an ordinary failure doesn't", !needsCare("Stuck at step 3") && !needsCare(null));
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pacing-")), "careful.json");
check("nothing saved yet", !isCareful(file, "a.test"));
markCareful(file, "a.test", 0);
check("careful for a week, only that website", isCareful(file, "a.test", 6 * 86_400_000) && !isCareful(file, "a.test", 8 * 86_400_000) && !isCareful(file, "b.test", 0));
console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);

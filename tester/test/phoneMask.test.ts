/**
 * The test phone number labels and stand-ins (src/phoneMask.ts).
 *
 *   npx tsx test/phoneMask.test.ts
 *
 * Two pool numbers that both end in 9700 must get different labels, the AI's stand-ins
 * must go back to the right real number, and no full number may survive hideNumbers.
 * Uses dummy numbers only.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "phone-mask-"));
process.env.WBT_OTP_NUMBERS = "+447000119700,+447000229700";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}

async function main() {
  const m = await import("../src/phoneMask");
  const a = m.numberLabel("+447000119700");
  const b = m.numberLabel("+447000229700");
  check("two numbers ending in 9700 get different labels", a !== b, `${a} / ${b}`);
  check("labels are short and keep only the last 4 digits", a === "Number 1 (…9700)" && b === "Number 2 (…9700)", `${a} / ${b}`);
  check("a number from another format gets the same label", m.numberLabel("07000 229700") === b);

  const text = "Texted +447000119700, then 07000 229700 and 447000229700; the office is 020 7946 0000.";
  const hidden = m.hideNumbers(text);
  check("hideNumbers removes every format of the pool numbers", !/119700|229700/.test(hidden), hidden);
  check("hideNumbers leaves other phone numbers alone", hidden.includes("020 7946 0000"));

  const forAi = m.toAiStandIns(`Phone to type: +447000229700. Page shows value="07000229700".`);
  check("the AI sees stand-ins only", !/229700/.test(forAi) && forAi.includes("+447700900002") && forAi.includes("07700900002"), forAi);
  const back = m.fromAiStandIns(`{"value":"+447700900002","other":"07700900001"}`);
  check("the AI's stand-ins go back to the right real numbers", back.includes("+447000229700") && back.includes("07000119700"), back);

  console.log(failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => {
  console.log("test crashed:", err?.stack ?? err);
  process.exit(1);
});

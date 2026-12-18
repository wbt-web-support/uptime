/** Choosing from a dropdown when the AI's choice isn't in its list (selectChoice.ts). */
import { pickOption, realOptions } from "../src/selectChoice";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (!ok) failures++;
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` - ${detail}` : ""}`);
}
const o = (label: string, value = label, disabled = false) => ({ label, value, disabled });
const cupra = [o("Select a model", ""), o("Born"), o("Formentor e-Hybrid", "formentor"), o("Tavascan")];

check("placeholders and empty entries aren't real choices", realOptions(cupra).map((x) => x.label).join() === "Born,Formentor e-Hybrid,Tavascan");
check("a model of another make (Q4 e-tron for Cupra): the first real model", pickOption(cupra, "Q4 e-tron")?.label === "Born");
check("the same words, other capitals: that one", pickOption(cupra, "tavascan")?.label === "Tavascan");
check("part of the words: the matching one", pickOption(cupra, "Formentor")?.label === "Formentor e-Hybrid");
check("the option's value instead of its words: that one", pickOption(cupra, "formentor")?.label === "Formentor e-Hybrid");
check("a curly or straight apostrophe is the same", pickOption([o("Choose"), o("I don’t know"), o("Yes")], "I don't know")?.label === "I don’t know");
check("a short entry doesn't match inside longer words", pickOption([o("-- Choose --"), o("Other"), o("A")], "A big house")?.label === "Other");
check("disabled entries are never chosen", pickOption([o("Old model", "old", true), o("New model")], "Old model")?.label === "New model");
check("no real choices: nothing", pickOption([o("Please select", "")], "Born") === null && pickOption([], "Born") === null);
console.log(failures ? `\n${failures} CHECK(S) FAILED` : "\nALL CHECKS PASSED");
process.exit(failures ? 1 : 0);

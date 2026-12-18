/**
 * Choosing from a dropdown when the AI's choice isn't in its list.
 *
 * Found via real testing (EV charger, "select your vehicle"): the AI chose the make
 * "Cupra" and then the model "Q4 e-tron", which is an Audi. The model list only has
 * Cupra models, so the choice failed and the website was wrongly marked as not answering
 * first time. A visitor can only pick what the list offers, so the tester does the same.
 */

export interface DropdownOption {
  label: string;
  value: string;
  disabled?: boolean;
}

// "Select a model", "-- Choose --", "Please select"...: not a real answer
const PLACEHOLDER = /^\s*(-+\s*)?((please )?(select|choose|pick)\b.*|-+|none|\.\.\.)\s*(-+)?\s*$/i;

const norm = (s: string) => s.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, " ").trim();

/** The real choices of a dropdown: no placeholder, empty or disabled entries. */
export function realOptions(options: DropdownOption[]): DropdownOption[] {
  return options.filter((o) => !o.disabled && (o.value.trim() !== "" || o.label.trim() !== "") && !PLACEHOLDER.test(o.label));
}

/**
 * The option to choose for the AI's wish: the same words first, then one containing
 * them (or contained in them), then the first real choice. Null when there is none.
 */
export function pickOption(options: DropdownOption[], wanted: string): DropdownOption | null {
  const real = realOptions(options);
  if (real.length === 0) return null;
  const w = norm(wanted);
  if (!w) return real[0];
  return (
    real.find((o) => norm(o.label) === w || norm(o.value) === w) ??
    real.find((o) => norm(o.label).includes(w) || (norm(o.label).length >= 3 && w.includes(norm(o.label)))) ??
    real[0]
  );
}

// Turns whatever an API call threw into one line a person can act on:
//
//   "<Where it happened>: <what it means, in plain words>. Details: <the original error>"
//
// - where: the page or tool and the action, e.g. "Funnel Test · Run test". API routes
//   pass it, so every error shown on a page says which tool and action it came from.
// - Known database errors (missing column or table, duplicate, no permission...) are
//   translated; the original text is kept after "Details:" for whoever fixes it.
//
// Without it a database outage showed as "Internal server error" (Supabase's Cloudflare
// answers 522 with an object that has a "title" and "detail" but no "message"), and a
// query problem as a bare "column funnels.test_status does not exist".

// Postgres / PostgREST error codes worth explaining. Others keep their own message.
function databaseMeaning(code: string, message: string): string | null {
  const quoted = (re: RegExp) => message.match(re)?.[1];
  switch (code) {
    case "42703": {
      const col = quoted(/column "?([\w.]+)"? does not exist/i) ?? "a column";
      return `The database didn't accept the request: it couldn't find ${col}. If a migration in the migrations folder hasn't been run yet, run it in the Supabase SQL Editor; if it has, the request itself is wrong (a bug in this app)`;
    }
    case "42P01":
    case "PGRST205": {
      const table = quoted(/(?:relation|table) "?([\w.]+)"?/i) ?? "a table";
      return `The database table ${table} doesn't exist yet. Run its migration (migrations folder) in the Supabase SQL Editor`;
    }
    case "PGRST204":
      return `The database doesn't have a column this app needs (${quoted(/'([\w]+)' column/i) ?? "see details"}). Run the missing migration in the Supabase SQL Editor`;
    case "23505":
      return "This already exists (the database refused a duplicate)";
    case "23503":
      return "A linked record is missing (it may have been deleted). Reload the page and try again";
    case "23502":
      return `A required value is missing (${quoted(/column "?([\w.]+)"?/i) ?? "see details"})`;
    case "42501":
    case "PGRST301":
      return "The database refused this for your login (no permission). Sign out and in again; if it keeps happening, the table's access rules need a look";
    case "PGRST116":
      return "Not found: it may have been deleted. Reload the page";
    case "57014":
      return "The database took too long and stopped the request. Try again in a minute";
    default:
      return null;
  }
}

function plainMessage(error: unknown): string {
  if (typeof error === "string" && error.trim()) return error;
  const e = (error ?? {}) as Record<string, any>;
  const status = Number(e.status ?? e.error_code);

  // Cloudflare in front of Supabase couldn't reach the database (520-530)
  if (e.cloudflare_error === true || (status >= 520 && status <= 530) || /supabase\.co/i.test(String(e.zone ?? ""))) {
    const what = typeof e.title === "string" ? `: ${e.title.replace(/^Error \d+:\s*/, "")}` : "";
    return `The database (Supabase) isn't answering right now (error ${status || "5xx"}${what}). Nothing was changed - wait a minute or two and try again.`;
  }

  const text = [e.message, e.details, e.detail, e.cause?.code, e.cause?.message].filter((v) => typeof v === "string").join(" ");
  if (/fetch failed|failed to fetch|load failed|network ?error|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR/i.test(text)) {
    return "Couldn't connect to the database or server - the network request failed. Check the internet connection, wait a minute and try again.";
  }

  const message = typeof e.message === "string" ? e.message.trim() : "";
  const meaning = typeof e.code === "string" ? databaseMeaning(e.code, message) : null;
  if (meaning) return `${meaning}. Details: ${message || e.code} (database error ${e.code})`;

  if (message) return message;
  if (typeof e.title === "string" && e.title.trim()) return e.title;
  return "Something went wrong on the server and it gave no details. Try again; if it keeps happening, the full error is in the app's terminal.";
}

/**
 * One line a person can act on. Pass `where` (page or tool, and the action) from API
 * routes so the message says where it happened, e.g. "Funnel Test · Run test".
 */
export function apiErrorMessage(error: unknown, where?: string): string {
  const message = plainMessage(error);
  // Already labelled (an error passed on from another labelled route): keep one label
  if (!where || message.startsWith(`${where}:`) || / · [^:]{2,40}: /.test(message.slice(0, 80))) return message;
  return `${where}: ${message}`;
}

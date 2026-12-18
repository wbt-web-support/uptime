/**
 * Does a link still work? Used by the whole-website check and by the quote form check.
 * Only GET/HEAD requests, the same a visitor's browser makes when following a link.
 */

// Lets a website tell the tester's requests apart in its logs
export const TESTER_HEADER = { "X-WBT-Funnel-Tester": "1" };

/** The status a link answers with, or why it didn't answer. */
export async function linkStatus(url: string): Promise<number | string> {
  try {
    let res = await fetch(url, { method: "HEAD", headers: TESTER_HEADER, redirect: "follow", signal: AbortSignal.timeout(10_000) });
    // Some servers refuse HEAD: ask again with GET
    if (res.status === 405 || res.status === 403 || res.status === 501) {
      res = await fetch(url, { method: "GET", headers: TESTER_HEADER, redirect: "follow", signal: AbortSignal.timeout(10_000) });
      res.body?.cancel().catch(() => {});
    }
    return res.status;
  } catch (err) {
    return err instanceof Error ? err.message.slice(0, 80) : "no answer";
  }
}

/**
 * Is it really broken? A page that doesn't exist (404, 410) or a server error (500+).
 * Not counted: 401/403/429 and the like (a website refusing automatic checks, e.g.
 * social media), and another website not answering the tester (often a bot block).
 */
export function isBrokenLink(status: number | string, sameSite: boolean): boolean {
  if (typeof status === "number") return status === 404 || status === 410 || status >= 500;
  return sameSite;
}

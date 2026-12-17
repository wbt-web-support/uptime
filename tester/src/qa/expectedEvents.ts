/**
 * The tracking events each funnel type is EXPECTED to fire. Used for the "fired: not
 * at all" rows in the QA report's "tracking seen, not sent" table (see report.ts).
 *
 * TEMPLATE - TO FILL IN with whoever looks after tracking. While a list is empty, the
 * report only shows what was seen. The funnel type comes from the funnel's URL (see
 * funnelTypeOf); "default" is used for a type whose list is empty.
 *
 * Each entry is an event name, optionally with the place it must be seen in front:
 *   "funnel_step"            the event name, seen anywhere (dataLayer, GA, Ads or Meta)
 *   "dataLayer: funnel_step" a dataLayer.push({ event: "funnel_step" })
 *   "ga: generate_lead"      a Google Analytics hit (GA4 "en=generate_lead")
 *   "ads: conversion"        a Google Ads conversion hit
 *   "meta: Lead"             a Meta (Facebook) pixel hit ("ev=Lead")
 * Names are compared without regard to upper/lower case.
 *
 * Test runs never send these hits on: they are seen in the browser and stopped there,
 * so test leads never count as conversions. When tag managers are blocked (a QA submit
 * against a live server), missing events are listed as "not verified" instead.
 *
 * Examples (copy into a list below and remove the //):
 *   boiler: [
 *     // "dataLayer: funnel_step",   // pushed on every step of the quote form
 *     // "dataLayer: generate_lead", // pushed once the lead is saved
 *     // "ga: generate_lead",        // GA4 event sent by GTM for that push
 *     // "meta: Lead",               // Meta pixel Lead event
 *   ],
 */
export const EXPECTED_EVENTS: Record<string, string[]> = {
  boiler: [
    // "dataLayer: funnel_step",
    // "dataLayer: generate_lead",
    // "ga: generate_lead",
    // "meta: Lead",
  ],
  ac: [],
  ev: [],
  solar: [],
  battery: [],
  ashp: [],
  roofing: [],
  default: [
    // "dataLayer: generate_lead",
  ],
};

/** Where an expected event must be seen; null = anywhere. */
export type EventPlace = "dataLayer" | "Google Analytics" | "Google Ads" | "Meta" | null;

const PLACES: Record<string, EventPlace> = {
  datalayer: "dataLayer",
  ga: "Google Analytics",
  analytics: "Google Analytics",
  ads: "Google Ads",
  meta: "Meta",
  facebook: "Meta",
};

/** "ga: generate_lead" -> { place: "Google Analytics", event: "generate_lead" } */
export function parseExpected(entry: string): { place: EventPlace; event: string } {
  const m = entry.match(/^\s*([a-z]+)\s*:\s*(.+?)\s*$/i);
  if (m && PLACES[m[1].toLowerCase()] !== undefined) return { place: PLACES[m[1].toLowerCase()], event: m[2] };
  return { place: null, event: entry.trim() };
}

export function funnelTypeOf(url: string): string {
  const u = url.toLowerCase();
  if (/battery/.test(u)) return "battery";
  if (/solar/.test(u)) return "solar";
  if (/ashp|heat-?pump/.test(u)) return "ashp";
  if (/\bev\b|ev-|charger|charging/.test(u)) return "ev";
  if (/air-?con|\bac\b|ac-funnel|\/ac\//.test(u)) return "ac";
  if (/roof/.test(u)) return "roofing";
  if (/boiler/.test(u)) return "boiler";
  return "default";
}

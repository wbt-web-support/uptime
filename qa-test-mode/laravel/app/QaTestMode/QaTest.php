<?php

namespace App\QaTestMode;

/**
 * The one place that decides "is this a test?".
 *
 * The test identity is the secret test email  qa+<SECRET>@<domain>  (optionally with a run id:
 * qa+<SECRET>-<RUNID>@<domain>) together with one of the company test phone numbers.
 * Real customers can't switch test mode on, because they don't know the secret.
 *
 * It also remembers, for the current web request only, whether that request is a test and why.
 */
final class QaTest
{
    /** Shortest secret we accept. A shorter one keeps test mode off. */
    public const MIN_SECRET_LENGTH = 16;

    // ---- State of the current request (reset at the start and end of every request) ----
    private static bool $isTest = false;
    private static bool $hasIdentity = false;
    private static string $reason = '';
    private static string $runId = '';
    private static string $group = '';

    /** Is test mode switched on and set up with a long enough secret? */
    public static function enabled(): bool
    {
        if (!config('qa.enabled')) {
            return false;
        }
        $secret = (string) config('qa.secret');

        return strlen($secret) >= self::MIN_SECRET_LENGTH && preg_match('/^[A-Za-z0-9]+$/', $secret) === 1;
    }

    // ------------------------------------------------------------------ test email

    /**
     * Finds the secret test email in a text. Returns null when there is none, otherwise the run id
     * it carries ('' when the address has no run id).
     */
    public static function findTestEmail(?string $text): ?string
    {
        if (!self::enabled() || $text === null || $text === '' || stripos($text, 'qa+') === false) {
            return null;
        }
        if (!preg_match_all('/qa\+([A-Za-z0-9]+)(?:-([A-Za-z0-9]{1,40}))?@([A-Za-z0-9.-]+)/i', $text, $matches, PREG_SET_ORDER)) {
            return null;
        }
        $secret = (string) config('qa.secret');
        $domain = (string) config('qa.email_domain');
        foreach ($matches as $hit) {
            // hash_equals compares in constant time, so the secret can't be guessed by timing.
            if (hash_equals($secret, $hit[1]) && ($domain === '' || strtolower($hit[3]) === $domain)) {
                return $hit[2] ?? '';
            }
        }

        return null;
    }

    public static function containsTestEmail(?string $text): bool
    {
        return self::findTestEmail($text) !== null;
    }

    // ------------------------------------------------------------------ test phone

    /** 07700 900001, +44 7700 900001 and 447700 900001 all become 07700 900001. */
    public static function normalisePhone(?string $phone): string
    {
        $digits = preg_replace('/\D+/', '', (string) $phone);
        if (str_starts_with($digits, '44')) {
            $digits = '0' . substr($digits, 2);
        }

        return $digits;
    }

    public static function isTestPhone(?string $phone): bool
    {
        $mine = self::normalisePhone($phone);
        if (strlen($mine) < 7) {
            return false;
        }
        foreach ((array) config('qa.phones', []) as $test) {
            if ($mine === self::normalisePhone($test)) {
                return true;
            }
        }

        return false;
    }

    // ------------------------------------------------------------------ submitted data

    /**
     * Checks the submitted data for the test identity: the secret email AND a test phone,
     * anywhere in the data (also inside nested arrays or JSON text such as "quotedata").
     * Returns null when the identity is not complete, otherwise the run id ('' if none).
     */
    public static function identityIn(array $input): ?string
    {
        $runId = null;
        $phone = false;
        array_walk_recursive($input, function ($value) use (&$runId, &$phone) {
            if (!is_string($value) || $value === '') {
                return;
            }
            $found = self::findTestEmail($value);
            if ($found !== null && $runId === null) {
                $runId = $found;
            }
            if (!$phone && preg_match('/^[\s+()\d-]{7,20}$/', $value) && self::isTestPhone($value)) {
                $phone = true;
            }
            // Phone numbers inside JSON text, e.g. quotedata = '{"phone":"+447..."}'.
            if (!$phone && strlen($value) > 20 && preg_match_all('/\+?\d[\d\s()-]{8,18}\d/', $value, $m)) {
                foreach ($m[0] as $candidate) {
                    if (self::isTestPhone($candidate)) {
                        $phone = true;
                        break;
                    }
                }
            }
        });

        return ($runId !== null && $phone) ? $runId : null;
    }

    // ------------------------------------------------------------------ request state

    public static function startRequest(string $group): void
    {
        self::$isTest = false;
        self::$hasIdentity = false;
        self::$reason = '';
        self::$runId = '';
        self::$group = $group;
    }

    public static function endRequest(): void
    {
        self::startRequest('');
    }

    /** Signal (a): the submitted data carries the full test identity. */
    public static function markIdentity(string $runId): void
    {
        self::$hasIdentity = true;
        self::markTest('test identity in the submit', $runId);
    }

    /** Signals (a) and (b): mark the request as a test. The first reason wins. */
    public static function markTest(string $reason, string $runId = ''): void
    {
        if (!self::$isTest) {
            self::$reason = $reason;
        }
        self::$isTest = true;
        if (self::$runId === '' && $runId !== '') {
            self::$runId = $runId;
        }
    }

    public static function requestIsTest(): bool
    {
        return self::$isTest && self::enabled();
    }

    public static function requestHasIdentity(): bool
    {
        return self::$hasIdentity && self::enabled();
    }

    public static function reason(): string
    {
        return self::$reason;
    }

    public static function runId(): string
    {
        return self::$runId;
    }

    /** "api" for funnel API requests, "web" for admin/web pages, "" outside a request. */
    public static function group(): string
    {
        return self::$group;
    }

    // ------------------------------------------------------------------ helpers

    /** The QA inbox, or '' when it is missing or not a valid email address. */
    public static function inbox(): string
    {
        $inbox = (string) config('qa.inbox');

        return filter_var($inbox, FILTER_VALIDATE_EMAIL) ? $inbox : '';
    }

    /** Replaces the secret in any text, so it is never shown or returned by the API. */
    public static function redact(?string $text): ?string
    {
        $secret = (string) config('qa.secret');
        if ($text === null || $secret === '') {
            return $text;
        }

        return str_ireplace($secret, '•••', $text);
    }
}

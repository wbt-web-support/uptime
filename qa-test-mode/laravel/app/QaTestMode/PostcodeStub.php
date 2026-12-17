<?php

namespace App\QaTestMode;

use Illuminate\Http\Client\Request as ClientRequest;
use Illuminate\Support\Facades\Http;

/**
 * Staging only (QA_POSTCODE_STUB=true): the paid postcode lookup (services.3xsoftware.co.uk)
 * is answered from saved answers in app/QaTestMode/postcodes, so tests cost nothing.
 * Only the test postcodes have saved answers: AA90 1XX, SW1A 1AA and EC1A 1BB.
 * Any other postcode gets a clear error instead of a paid call.
 */
class PostcodeStub
{
    public static function register(): void
    {
        $host = (string) config('qa.postcode_host');
        // Only this host is faked. Every other HTTP call (for example Stripe) is sent as normal.
        Http::fake([
            $host . '/*' => fn (ClientRequest $request) => self::answer($request),
        ]);
    }

    private static function answer(ClientRequest $request)
    {
        parse_str((string) parse_url($request->url(), PHP_URL_QUERY), $query);
        $postcode = strtoupper(preg_replace('/\s+/', '', (string) ($query['postcode'] ?? '')));
        $file = __DIR__ . '/postcodes/' . $postcode . '.xml';

        if ($postcode !== '' && preg_match('/^[A-Z0-9]{5,8}$/', $postcode) && is_file($file)) {
            return Http::response(file_get_contents($file), 200, ['Content-Type' => 'text/xml']);
        }

        $error = '<?xml version="1.0" encoding="utf-8"?><SearchResult><Error><Description>'
            . 'QA postcode stub: no saved answer for this postcode. Use AA90 1XX, SW1A 1AA or EC1A 1BB.'
            . '</Description></Error></SearchResult>';

        return Http::response($error, 200, ['Content-Type' => 'text/xml']);
    }
}

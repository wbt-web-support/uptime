<?php

namespace App\QaTestMode;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Log;

/**
 * Runs before every api and web request.
 *
 *  1. Resets the test flag, so nothing can carry over from an earlier request.
 *  2. Signal (a): if the submitted data has the secret test email AND a test phone,
 *     the request is a test. Every email sent while handling it goes to the QA inbox.
 *  3. Stripe safety: a test request (or, with QA_REQUIRE_STRIPE_TEST_KEY, every request)
 *     may only create a PaymentIntent with a Stripe TEST key.
 *
 * It never changes the request or the normal response.
 */
class DetectTestSubmit
{
    public function handle(Request $request, Closure $next, string $group = 'api')
    {
        QaTest::startRequest($group);

        try {
            if (QaTest::enabled()) {
                $runId = QaTest::identityIn($request->all());
                if ($runId !== null) {
                    QaTest::markIdentity($runId);
                }

                $refusal = $this->stripeRefusal($request);
                if ($refusal !== null) {
                    return $refusal;
                }
            }

            return $next($request);
        } finally {
            // Reset so the flag can never carry over to the next request.
            QaTest::endRequest();
        }
    }

    /** Stops a PaymentIntent being created with a LIVE Stripe key during testing. */
    private function stripeRefusal(Request $request)
    {
        $isIntentPath = false;
        foreach ((array) config('qa.stripe_intent_paths', []) as $path) {
            if ($request->is($path)) {
                $isIntentPath = true;
                break;
            }
        }
        if (!$isIntentPath) {
            return null;
        }
        $mustBeTestKey = QaTest::requestIsTest() || config('qa.require_stripe_test_key');
        $isTestKey = str_starts_with((string) env('STRIPE_PAY_CLIENT_SECRET', ''), 'sk_test_');
        if (!$mustBeTestKey || $isTestKey) {
            return null;
        }
        Log::warning('QA test mode: refused to create a Stripe PaymentIntent with a non-test key.');

        return response()->json([
            'success' => false,
            'message' => 'QA test mode: payments are only possible with a Stripe TEST key here.',
        ], 409);
    }
}

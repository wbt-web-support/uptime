<?php

namespace App\QaTestMode;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Routing\Controller;
use Illuminate\Support\Facades\Schema;
use Throwable;

/**
 * The endpoints the Funnel Tester uses. All need "Authorization: Bearer <QA_API_TOKEN>".
 * Without a valid token (or with test mode off) they answer 404, as if they didn't exist.
 * The secret is never returned: it is replaced with ••• in everything sent back.
 *
 *  GET  /api/qa/status                 is test mode on and set up?
 *  GET  /api/qa/messages?run=<RUNID>   copies of the test emails of one test run
 *  POST /api/qa/test-data/preview      how many test rows "Clear test data" would delete
 *  POST /api/qa/test-data/delete       delete them (needs the token from the preview)
 */
class QaApiController extends Controller
{
    public function status(Request $request): JsonResponse
    {
        if ($denied = $this->deny($request)) {
            return $denied;
        }
        $mailer = (array) config('mail.mailers.qa', []);

        return response()->json([
            'enabled' => QaTest::enabled(),
            'environment' => config('qa.environment'),
            'inbox_set' => QaTest::inbox() !== '',
            'qa_mailer_set' => ($mailer['transport'] ?? '') !== '' && (($mailer['transport'] ?? '') !== 'smtp' || !empty($mailer['host'])),
            'mail_from_set' => (bool) filter_var((string) config('qa.mail_from'), FILTER_VALIDATE_EMAIL),
            'phones_set' => count((array) config('qa.phones')) > 0,
            'store_copies' => (bool) config('qa.store_copies'),
            'messages_table' => $this->hasMessagesTable(),
            'postcode_stub' => (bool) config('qa.postcode_stub'),
            'stripe_test_key' => str_starts_with((string) env('STRIPE_PAY_CLIENT_SECRET', ''), 'sk_test_'),
            'require_stripe_test_key' => (bool) config('qa.require_stripe_test_key'),
            'cleanup_days' => (int) config('qa.cleanup_days'),
        ]);
    }

    public function messages(Request $request): JsonResponse
    {
        if ($denied = $this->deny($request)) {
            return $denied;
        }
        $run = (string) $request->query('run', '');
        if (!preg_match('/^[A-Za-z0-9]{1,40}$/', $run)) {
            return response()->json(['error' => 'run must be the run id (letters and numbers).'], 422);
        }
        $rows = QaMessage::where('run_id', $run)->orderBy('id')->limit(200)->get();

        return response()->json(['run' => $run, 'messages' => $rows->map->toTesterArray()->values()]);
    }

    public function previewTestData(Request $request, TestDataCleaner $cleaner): JsonResponse
    {
        if ($denied = $this->deny($request)) {
            return $denied;
        }

        return response()->json($cleaner->preview());
    }

    public function deleteTestData(Request $request, TestDataCleaner $cleaner): JsonResponse
    {
        if ($denied = $this->deny($request)) {
            return $denied;
        }
        $token = (string) $request->input('token', '');
        if ($token === '') {
            return response()->json(['error' => 'Preview first, then send its token.'], 422);
        }
        try {
            return response()->json($cleaner->delete($token));
        } catch (Throwable $e) {
            return response()->json(['error' => $e->getMessage()], 409);
        }
    }

    private function hasMessagesTable(): bool
    {
        try {
            return Schema::hasTable('qa_messages');
        } catch (Throwable $e) {
            return false; // database not reachable
        }
    }

    private function deny(Request $request): ?JsonResponse
    {
        $expected = (string) config('qa.api_token');
        $given = (string) $request->bearerToken();
        if (!QaTest::enabled() || strlen($expected) < 24 || $given === '' || !hash_equals($expected, $given)) {
            return response()->json(['message' => 'Not Found'], 404);
        }

        return null;
    }
}

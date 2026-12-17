<?php

namespace App\QaTestMode;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Schema;
use Throwable;

/**
 * Watches the lead, booking and payment models listed in config/qa (lead_models).
 * No model or controller file is changed: it listens to Laravel's own model events.
 *
 *  - Signal (b) "a test lead is loaded": later steps (payment, booking, extra quote emails)
 *    only send record_id / record_Id / recordid / save_quote_recordid. When the controller
 *    loads that row and it has is_test = 1, the whole request becomes a test.
 *    Only for API requests, so admin pages are never affected.
 *  - Signal (c) "a lead is created in a test request": the new row is saved with is_test = 1.
 */
class LeadWatcher
{
    /** table => does it have the is_test column? (cached for the life of the process) */
    private static array $hasColumn = [];

    public static function register(): void
    {
        foreach (array_keys((array) config('qa.lead_models', [])) as $class) {
            Event::listen("eloquent.retrieved: {$class}", [self::class, 'retrieved']);
            Event::listen("eloquent.creating: {$class}", [self::class, 'creating']);
        }
    }

    public static function retrieved(Model $model): void
    {
        if (!QaTest::enabled() || QaTest::group() !== 'api') {
            return;
        }
        try {
            if ((int) $model->getAttribute('is_test') !== 1) {
                return;
            }
            $emailColumn = self::emailColumn($model);
            $runId = $emailColumn ? (QaTest::findTestEmail((string) $model->getAttribute($emailColumn)) ?? '') : '';
            QaTest::markTest('test lead loaded (' . $model->getTable() . ')', $runId);
        } catch (Throwable $e) {
            Log::warning('QA test mode: could not check a loaded lead.', ['error' => $e->getMessage()]);
        }
    }

    public static function creating(Model $model): void
    {
        // Rows created by a test request: the first lead (identity in the submit) and the
        // payment/booking rows of a later step on a test lead.
        if (!QaTest::requestIsTest()) {
            return;
        }
        try {
            if (self::tableHasIsTest($model->getTable())) {
                $model->setAttribute('is_test', 1);
            } else {
                Log::warning('QA test mode: table has no is_test column yet, run the QA migration.', [
                    'table' => $model->getTable(),
                ]);
            }
        } catch (Throwable $e) {
            Log::warning('QA test mode: could not mark a new test row.', ['error' => $e->getMessage()]);
        }
    }

    public static function tableHasIsTest(string $table): bool
    {
        if (!array_key_exists($table, self::$hasColumn)) {
            self::$hasColumn[$table] = Schema::hasColumn($table, 'is_test');
        }

        return self::$hasColumn[$table];
    }

    private static function emailColumn(Model $model): ?string
    {
        $info = config('qa.lead_models.' . get_class($model));

        return is_array($info) ? ($info[1] ?? null) : null;
    }
}

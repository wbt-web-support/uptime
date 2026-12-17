<?php

namespace App\QaTestMode;

use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

/**
 * Finds and deletes test data. Used by "Clear test data" (Funnel Tester) and the daily cleanup.
 *
 * A row is only ever deleted when BOTH are true:
 *   - is_test = 1, and
 *   - its email column contains the secret test identity (checked again here in PHP).
 * Tables without an email column are never deleted from; they are listed as "kept".
 */
class TestDataCleaner
{
    /**
     * Counts the rows that would be deleted.
     *
     * @param int|null $olderThanDays only rows older than this (needs a created_at column)
     * @return array{tables: array<string, int>, kept: array<string, string>, total: int, token: string}
     */
    public function preview(?int $olderThanDays = null): array
    {
        $ids = $this->findIds($olderThanDays, $kept);
        $tables = array_map('count', $ids);

        return [
            'tables' => $tables,
            'kept' => $kept,
            'total' => array_sum($tables),
            'token' => $this->token($ids),
        ];
    }

    /**
     * Deletes exactly the rows from the preview. Refuses when the rows changed since the preview.
     *
     * @return array{deleted: array<string, int>, total: int}
     */
    public function delete(string $token, ?int $olderThanDays = null): array
    {
        $ids = $this->findIds($olderThanDays, $kept);
        if (!hash_equals($this->token($ids), $token)) {
            throw new \RuntimeException('The test data changed since the preview. Preview again before deleting.');
        }
        $deleted = [];
        DB::transaction(function () use ($ids, &$deleted) {
            foreach ($ids as $table => $list) {
                $count = 0;
                foreach (array_chunk($list, 500) as $chunk) {
                    // Same two conditions again in SQL, so nothing else can ever be deleted.
                    $count += DB::table($table)->whereIn('id', $chunk)->where('is_test', 1)->delete();
                }
                $deleted[$table] = $count;
            }
        });

        return ['deleted' => $deleted, 'total' => array_sum($deleted)];
    }

    /** Deletes copies of test emails older than the cleanup period. */
    public function deleteOldMessages(int $days): int
    {
        if (!Schema::hasTable('qa_messages')) {
            return 0;
        }

        return DB::table('qa_messages')->where('created_at', '<', now()->subDays($days))->delete();
    }

    /** @return array<string, int[]> table => ids */
    private function findIds(?int $olderThanDays, ?array &$kept): array
    {
        $kept = [];
        $ids = [];
        $tables = [];
        foreach ((array) config('qa.lead_models', []) as [$table, $emailColumn]) {
            // Several models share one table (for example monthly_payment_details).
            if (!isset($tables[$table]) || ($tables[$table] === null && $emailColumn !== null)) {
                $tables[$table] = $emailColumn;
            }
        }
        ksort($tables);
        foreach ($tables as $table => $emailColumn) {
            if (!Schema::hasTable($table) || !Schema::hasColumn($table, 'is_test')) {
                continue;
            }
            if ($emailColumn === null) {
                $kept[$table] = 'no email column, so it cannot be matched to the test identity';
                continue;
            }
            $query = DB::table($table)->where('is_test', 1)->where($emailColumn, 'like', 'qa+%')->select('id', $emailColumn);
            if ($olderThanDays !== null) {
                if (!Schema::hasColumn($table, 'created_at')) {
                    $kept[$table] = 'no created_at column, so its age is unknown';
                    continue;
                }
                $query->where('created_at', '<', now()->subDays($olderThanDays));
            }
            $found = [];
            foreach ($query->orderBy('id')->cursor() as $row) {
                if (QaTest::containsTestEmail((string) $row->{$emailColumn})) {
                    $found[] = (int) $row->id;
                }
            }
            if ($found) {
                $ids[$table] = $found;
            }
        }

        return $ids;
    }

    private function token(array $ids): string
    {
        return hash_hmac('sha256', json_encode($ids), (string) config('app.key'));
    }
}

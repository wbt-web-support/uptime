<?php

namespace App\QaTestMode;

use Illuminate\Console\Command;

/**
 * php artisan qa:clean-test-data            deletes test data older than QA_CLEANUP_DAYS (30)
 * php artisan qa:clean-test-data --dry-run  only shows what it would delete
 *
 * Runs every day by itself when Laravel's scheduler runs (cron: php artisan schedule:run).
 * Same rule as "Clear test data": only rows with is_test = 1 AND the secret test email.
 */
class CleanTestDataCommand extends Command
{
    protected $signature = 'qa:clean-test-data {--days= : Age in days (default QA_CLEANUP_DAYS)} {--dry-run : Only show the counts}';

    protected $description = 'Delete QA test leads and test email copies older than the cleanup period';

    public function handle(TestDataCleaner $cleaner): int
    {
        if (!QaTest::enabled()) {
            $this->info('QA test mode is off. Nothing to do.');

            return self::SUCCESS;
        }
        $days = (int) ($this->option('days') ?: config('qa.cleanup_days', 30));
        $preview = $cleaner->preview($days);

        foreach ($preview['tables'] as $table => $count) {
            $this->line("  {$table}: {$count}");
        }
        foreach ($preview['kept'] as $table => $why) {
            $this->line("  {$table}: kept ({$why})");
        }
        $this->info("Test rows older than {$days} days: {$preview['total']}");

        if ($this->option('dry-run')) {
            return self::SUCCESS;
        }
        $result = $preview['total'] > 0 ? $cleaner->delete($preview['token'], $days) : ['total' => 0];
        $messages = $cleaner->deleteOldMessages($days);
        $this->info("Deleted {$result['total']} test rows and {$messages} old test email copies.");

        return self::SUCCESS;
    }
}

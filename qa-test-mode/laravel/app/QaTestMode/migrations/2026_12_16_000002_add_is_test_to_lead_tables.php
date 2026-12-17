<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * Adds ONE column, is_test (0 or 1, default 0), to each lead, booking and payment table listed
 * in app/QaTestMode/config.php. Add-columns-only: no data is changed, every existing row gets 0.
 * Tables that don't exist, or already have the column, are skipped.
 *
 * Note: on very large tables an ALTER TABLE can take a while. Run it on staging first.
 */
return new class extends Migration
{
    private function tables(): array
    {
        $config = require __DIR__ . '/../config.php';

        return array_values(array_unique(array_map(fn ($info) => $info[0], $config['lead_models'])));
    }

    public function up(): void
    {
        foreach ($this->tables() as $name) {
            if (!Schema::hasTable($name) || Schema::hasColumn($name, 'is_test')) {
                continue;
            }
            Schema::table($name, function (Blueprint $table) {
                $table->boolean('is_test')->default(false);
            });
        }
    }

    public function down(): void
    {
        foreach ($this->tables() as $name) {
            if (Schema::hasTable($name) && Schema::hasColumn($name, 'is_test')) {
                Schema::table($name, function (Blueprint $table) {
                    $table->dropColumn('is_test');
                });
            }
        }
    }
};

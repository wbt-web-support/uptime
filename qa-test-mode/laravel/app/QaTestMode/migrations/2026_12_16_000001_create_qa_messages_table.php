<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

/**
 * New table for copies of test emails. Adds a table only: nothing existing is changed.
 */
return new class extends Migration
{
    public function up(): void
    {
        if (Schema::hasTable('qa_messages')) {
            return;
        }
        Schema::create('qa_messages', function (Blueprint $table) {
            $table->id();
            $table->string('run_id', 40)->nullable()->index();  // the test run, from qa+SECRET-RUNID@
            $table->string('channel', 20)->default('mail');
            $table->string('role', 20)->nullable();             // owner or customer
            $table->string('status', 30);                       // sent_to_qa_inbox or blocked
            $table->string('reason', 255)->nullable();
            $table->string('request_path', 255)->nullable();
            $table->json('original_to')->nullable();            // who it WOULD have gone to
            $table->json('original_cc')->nullable();
            $table->json('original_bcc')->nullable();
            $table->string('sent_to', 255)->nullable();         // the QA inbox, or empty when blocked
            $table->string('subject', 500)->nullable();
            $table->longText('body_text')->nullable();
            $table->longText('body_html')->nullable();
            $table->timestamps();
            $table->index('created_at');
        });
    }

    public function down(): void
    {
        Schema::dropIfExists('qa_messages');
    }
};

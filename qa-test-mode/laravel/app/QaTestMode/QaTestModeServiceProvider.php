<?php

namespace App\QaTestMode;

use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Mail\Events\MessageSending;
use Illuminate\Routing\Router;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Route;
use Illuminate\Support\ServiceProvider;

/**
 * Switches on the QA test mode block. Everything for test mode lives in this folder
 * (app/QaTestMode). The only line outside it is this provider in config/app.php.
 * Remove that line and the block is gone completely.
 *
 * With QA_TEST_ENABLED=false every part below does nothing, so the app behaves as today.
 */
class QaTestModeServiceProvider extends ServiceProvider
{
    public function register(): void
    {
        $this->mergeConfigFrom(__DIR__ . '/config.php', 'qa');

        // The separate mailer for test emails ("qa"). The client's own SMTP is never used for them.
        $this->app->booted(function () {
            config(['mail.mailers.qa' => config('qa.mailer')]);
        });
    }

    public function boot(Router $router): void
    {
        // Creates qa_messages and adds the is_test columns when migrations run.
        $this->loadMigrationsFrom(__DIR__ . '/migrations');

        // Signal (a) and the flag reset, on every api and web request.
        $router->pushMiddlewareToGroup('api', DetectTestSubmit::class . ':api');
        $router->pushMiddlewareToGroup('web', DetectTestSubmit::class . ':web');

        // If Laravel Octane is ever added, reset the flag on every request there too.
        if (class_exists(\Laravel\Octane\Events\RequestReceived::class)) {
            Event::listen(\Laravel\Octane\Events\RequestReceived::class, fn () => QaTest::startRequest(''));
        }

        // Signals (b) and (c): watch the lead, booking and payment models.
        LeadWatcher::register();

        // The email gateway: checks every email just before it is sent.
        Event::listen(MessageSending::class, [RouteTestMail::class, 'handle']);

        // Endpoints for the Funnel Tester (answer 404 unless test mode is on and the token matches).
        Route::prefix('api/qa')->middleware('api')->group(function () {
            Route::get('status', [QaApiController::class, 'status']);
            Route::get('messages', [QaApiController::class, 'messages']);
            Route::post('test-data/preview', [QaApiController::class, 'previewTestData']);
            Route::post('test-data/delete', [QaApiController::class, 'deleteTestData']);
        });

        // Staging only: answer the paid postcode lookup from saved answers.
        if (config('qa.enabled') && config('qa.postcode_stub')) {
            PostcodeStub::register();
        }

        // Daily cleanup of test data older than QA_CLEANUP_DAYS (needs cron: php artisan schedule:run).
        if ($this->app->runningInConsole()) {
            $this->commands([CleanTestDataCommand::class]);
            $this->callAfterResolving(Schedule::class, function (Schedule $schedule) {
                $schedule->command('qa:clean-test-data')->dailyAt('03:30')->withoutOverlapping();
            });
        }
    }
}

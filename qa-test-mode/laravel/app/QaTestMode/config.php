<?php

/*
|--------------------------------------------------------------------------
| QA test mode settings
|--------------------------------------------------------------------------
|
| All values come from the .env file. Nothing secret is written here.
| With QA_TEST_ENABLED=false (the default) the whole QA block does nothing
| and the app behaves exactly as before.
|
*/

$list = fn (string $value) => array_values(array_filter(array_map('trim', explode(',', $value))));

return [

    // Master switch. false = test mode is off, the app behaves exactly as today.
    'enabled' => filter_var(env('QA_TEST_ENABLED', false), FILTER_VALIDATE_BOOLEAN),

    // "staging" or "live". Shown to the Funnel Tester; live runs need more checks there.
    'environment' => strtolower((string) env('QA_ENVIRONMENT', 'staging')),

    // The secret part of the test email: qa+<SECRET>@<domain> or qa+<SECRET>-<RUNID>@<domain>.
    // At least 16 letters and numbers, or test mode stays off.
    'secret' => (string) env('QA_TEST_SECRET', ''),

    // Only accept the test email on this domain (for example our company domain).
    // Leave empty to accept the secret on any domain.
    'email_domain' => strtolower(trim((string) env('QA_TEST_EMAIL_DOMAIN', ''))),

    // The company test phone numbers, comma separated, e.g. +447000000001,+447000000002.
    // A submit is a TEST only when it has the secret email AND one of these numbers.
    'phones' => $list((string) env('QA_TEST_PHONES', '')),

    // The company mailbox that receives every test email instead of the client's owner/admin.
    // If this is empty or not a valid email, test emails are BLOCKED (never sent to the client).
    'inbox' => trim((string) env('QA_TEST_INBOX', '')),

    // The separate mailer for test emails, so the client's own SMTP is never used for them.
    // On staging point it at Mailpit (for example host mailpit, port 1025, no username/password).
    'mailer' => [
        'transport' => env('QA_MAIL_TRANSPORT', 'smtp'),    // smtp, or "array" in automated tests
        'host' => env('QA_MAIL_HOST', ''),
        'port' => (int) env('QA_MAIL_PORT', 1025),
        'username' => env('QA_MAIL_USERNAME'),
        'password' => env('QA_MAIL_PASSWORD'),
        'encryption' => env('QA_MAIL_ENCRYPTION'),          // empty, tls or ssl
        'timeout' => 15,
    ],
    // Sender address for test emails (the client's own sender would be refused by the QA server).
    'mail_from' => trim((string) env('QA_MAIL_FROM', '')),

    // Keep a copy of every test email in qa_messages, so the test tool can check it.
    'store_copies' => filter_var(env('QA_TEST_STORE_COPIES', true), FILTER_VALIDATE_BOOLEAN),

    // Token the Funnel Tester uses to read /api/qa/* (at least 24 characters).
    // Empty = the /api/qa endpoints answer 404 and can't be used.
    'api_token' => (string) env('QA_API_TOKEN', ''),

    // Staging only: answer the paid postcode lookup from saved answers (AA90 1XX, SW1A 1AA, EC1A 1BB).
    'postcode_stub' => filter_var(env('QA_POSTCODE_STUB', false), FILTER_VALIDATE_BOOLEAN),
    'postcode_host' => 'services.3xsoftware.co.uk',

    // A test request may only create a Stripe PaymentIntent with a TEST key.
    // Set true on staging to apply that rule to every request there.
    'require_stripe_test_key' => filter_var(env('QA_REQUIRE_STRIPE_TEST_KEY', false), FILTER_VALIDATE_BOOLEAN),
    'stripe_intent_paths' => ['api/payment/create'],

    // Test data older than this is deleted by the daily cleanup (php artisan qa:clean-test-data).
    'cleanup_days' => (int) env('QA_CLEANUP_DAYS', 30),

    /*
    | The tables that hold leads, bookings and payments.
    | model => [table, email column (or null), phone column (or null)]
    | Each table gets an is_test column (migration in this folder). When a test request
    | creates a row it is saved with is_test = 1. When an API request loads a row with
    | is_test = 1, every email in that request goes to the QA inbox.
    */
    'lead_models' => [
        \App\Models\SaveQuote::class => ['save_quote', 'Email_Id', 'phoneNumber'],
        \App\Models\AC\ACQuoteSave::class => ['ac_quote_save', 'email', 'phone'],
        \App\Models\EV\EvCustomer::class => ['ev_customer', 'email', 'phone'],
        \App\Models\SolarCustomerDetail::class => ['solar_customer', 'Email_Id', 'phoneNumber'],
        \App\Models\BatteryStorageForm::class => ['battery_storage_customer', 'Email_Id', 'phoneNumber'],
        \App\Models\BatteryStorageSave::class => ['battery_storage_save_quote_detail', 'email', 'phone'],
        \App\Models\ashp\AshpCustomer::class => ['ashp_customer', 'email', 'phone'],
        \App\Models\RoofingCustomer::class => ['roofing_customer', 'email', 'phone'],
        \App\Models\SaveBoilerRepair::class => ['save_boiler_repair', 'Email_Id', 'phoneNumber'],
        \App\Models\SaveBoilerCoverPlan::class => ['save_boiler_cover_plan', 'Email_Id', 'phoneNumber'],
        \App\Models\SaveBookingOnline::class => ['save_booking_online_detail', 'Email_Id', 'phoneNumber'],
        \App\Models\SolarESurvey::class => ['solar_esurvey', 'email', 'phone'],
        \App\Models\SaveProductBooking::class => ['save_product_booking', 'email', null],
        \App\Models\BookOnlineDetail::class => ['bookonline_detail', 'email', 'phone'],
        \App\Models\BookingSurvey::class => ['schedule_meeting', 'email', 'phone'],
        \App\Models\ashp\BookingSurveyASHP::class => ['ashp_schedule_meeting', 'email', 'phone'],
        \App\Models\BookingSurveyBatteryStorage::class => ['battery_storage_schedule_meeting', 'email', 'phone'],
        \App\Models\SolarBookSurvey::class => ['solar_book_survey', 'email', 'phone'],
        \App\Models\BoilerRepairServiceDetail::class => ['book_boiler_repair_service', 'Email_Id', 'phoneNumber'],
        \App\Models\PaymentDetail::class => ['paymentDetail', 'email', 'phone'],
        \App\Models\AC\PaymentDetail::class => ['paymentDetail_ac', 'email', 'phone'],
        \App\Models\EV\PaymentDetail::class => ['paymentDetail_ev', 'email', 'phone'],
        // Payment rows without an email column: marked is_test, but "Clear test data" can't
        // match them to the test identity, so it leaves them and says so (see README).
        \App\Models\MonthyPaymentDetail::class => ['monthly_payment_details', null, null],
        \App\Models\AC\MonthyPaymentDetail::class => ['monthly_payment_details', null, null],
        \App\Models\EV\MonthyPaymentDetail::class => ['monthly_payment_details', null, null],
        \App\Models\PhoneixPaymentDetail::class => ['phoneix_payement_detail', null, null],
        \App\Models\AC\PhoneixPaymentDetail::class => ['phoneix_payement_detail', null, null],
        \App\Models\EV\PhoneixPaymentDetail::class => ['phoneix_payement_detail', null, null],
        \App\Models\StripePaymentDetail::class => ['stripe_payement_detail', null, null],
        \App\Models\AC\StripePaymentDetail::class => ['stripe_payement_detail', null, null],
        \App\Models\EV\StripePaymentDetail::class => ['stripe_payement_detail', null, null],
    ],

];

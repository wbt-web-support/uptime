<?php

namespace Tests\Feature\QaTestMode;

use App\QaTestMode\DetectTestSubmit;
use App\QaTestMode\PostcodeStub;
use App\QaTestMode\QaTest;
use Illuminate\Support\Facades\Http;
use Illuminate\Support\Facades\Mail;
use Illuminate\Support\Facades\Route;
use Tests\TestCase;

/**
 * Proves the QA test mode block is safe, without a database:
 *  - real customers' emails are untouched,
 *  - test emails only reach the QA inbox, through the separate qa mailer,
 *  - a test email that can't be routed is blocked (never sent to the client),
 *  - switched off = exactly today's behaviour.
 *
 * Both mailers use the "array" transport, so nothing is really sent.
 * Run:  php artisan test tests/Feature/QaTestMode/QaTestModeTest.php
 */
class QaTestModeTest extends TestCase
{
    private const SECRET = 'Abc123SecretForTests9876';
    private const INBOX = 'qa-inbox@company.test';
    private const PHONE = '+447000000001';
    private const OWNER = 'owner@client.test';
    private const CC = 'admin@client.test';

    protected function setUp(): void
    {
        parent::setUp();
        config([
            'mail.default' => 'array',
            'mail.mailers.qa' => ['transport' => 'array'],
            'qa.enabled' => true,
            'qa.secret' => self::SECRET,
            'qa.email_domain' => '',
            'qa.phones' => [self::PHONE, '+447000000002'],
            'qa.inbox' => self::INBOX,
            'qa.mail_from' => 'qa-sender@company.test',
            'qa.store_copies' => false,
        ]);
        QaTest::endRequest();

        // A fake submit route that sends an owner email (with Cc and Reply-To) and a customer email,
        // the same way the real controllers do.
        Route::post('/qa-probe-submit', function () {
            Mail::raw('New enquiry from ' . request('Email_Id'), fn ($m) => $m
                ->to(self::OWNER)->cc(self::CC)->replyTo('reply@client.test')->subject('New Boiler Enquiry'));
            Mail::raw('Thank you for your enquiry', fn ($m) => $m
                ->to((string) request('Email_Id', 'nobody@example.test'))->cc(self::CC)->subject('Your quote'));

            return response()->json(['success' => true, 'identity' => QaTest::requestHasIdentity()]);
        })->middleware(DetectTestSubmit::class . ':api');
    }

    private function testEmail(string $secret = self::SECRET, string $run = 'run42'): string
    {
        return 'qa+' . $secret . ($run !== '' ? '-' . $run : '') . '@company.test';
    }

    /** Where each email sent through a mailer really went (the SMTP envelope). */
    private function deliveredTo(string $mailer = 'array'): array
    {
        return Mail::mailer($mailer)->getSymfonyTransport()->messages()
            ->map(fn ($sent) => array_map(fn ($a) => $a->getAddress(), $sent->getEnvelope()->getRecipients()))
            ->values()->all();
    }

    private function submit(array $data): void
    {
        $this->postJson('/qa-probe-submit', $data)->assertOk();
    }

    public function test_normal_customer_still_reaches_the_owner(): void
    {
        $this->submit(['Email_Id' => 'jane@gmail.test', 'phoneNumber' => '07123456789']);

        $this->assertSame([[self::OWNER, self::CC], ['jane@gmail.test', self::CC]], $this->deliveredTo());
        $this->assertSame([], $this->deliveredTo('qa'));
    }

    public function test_test_submit_goes_only_to_the_qa_inbox_through_the_qa_mailer(): void
    {
        $this->submit(['Email_Id' => $this->testEmail(), 'phoneNumber' => '07000 000001']);

        $this->assertSame([], $this->deliveredTo(), 'nothing may go through the client mailer');
        $this->assertSame([[self::INBOX], [self::INBOX]], $this->deliveredTo('qa'));

        $first = Mail::mailer('qa')->getSymfonyTransport()->messages()->first()->getOriginalMessage();
        $this->assertSame([], $first->getCc());
        $this->assertSame([], $first->getBcc());
        $this->assertSame([], $first->getReplyTo());
        $this->assertSame('qa-sender@company.test', $first->getFrom()[0]->getAddress());
        $this->assertSame('run42', $first->getHeaders()->get('X-QA-Run')->getBodyAsString());
        $this->assertSame(self::OWNER, $first->getHeaders()->get('X-QA-Original-To')->getBodyAsString());
        $this->assertSame('New Boiler Enquiry', $first->getSubject()); // content unchanged
    }

    public function test_identity_needs_email_and_phone(): void
    {
        $response = $this->postJson('/qa-probe-submit', ['Email_Id' => $this->testEmail(), 'phoneNumber' => '07123456789']);

        $response->assertJson(['identity' => false]);
        // Still safe: both emails contain the secret address, so the body safety net (d) catches them.
        $this->assertSame([], $this->deliveredTo());
        $this->assertCount(2, $this->deliveredTo('qa'));
    }

    public function test_identity_inside_json_quotedata_is_found(): void
    {
        $response = $this->postJson('/qa-probe-submit', [
            'quotedata' => json_encode(['customer' => ['email' => $this->testEmail(), 'phone' => '+44 7000 000002']]),
        ]);

        $response->assertJson(['identity' => true]);
    }

    public function test_wrong_secret_is_treated_as_a_real_customer(): void
    {
        $this->submit(['Email_Id' => $this->testEmail('WrongSecret1234567890'), 'phoneNumber' => self::PHONE]);

        $this->assertSame([self::OWNER, self::CC], $this->deliveredTo()[0]);
        $this->assertSame([], $this->deliveredTo('qa'));
    }

    public function test_body_safety_net_outside_a_submit(): void
    {
        // For example a payment email sent on a later request that has no email field.
        Mail::html('<p>Customer: qa&#43;' . self::SECRET . '@company.test</p>', fn ($m) => $m
            ->to(self::OWNER)->cc(self::CC)->subject('Payment received'));

        $this->assertSame([], $this->deliveredTo());
        $this->assertSame([[self::INBOX]], $this->deliveredTo('qa'));
    }

    public function test_missing_qa_inbox_blocks_test_email(): void
    {
        config(['qa.inbox' => '']);
        $this->submit(['Email_Id' => $this->testEmail(), 'phoneNumber' => self::PHONE]);

        $this->assertSame([], $this->deliveredTo(), 'fail closed: never to the client');
        $this->assertSame([], $this->deliveredTo('qa'));
    }

    public function test_qa_mailer_not_set_up_blocks_test_email(): void
    {
        config(['mail.mailers.qa' => ['transport' => 'smtp', 'host' => '']]);
        $this->submit(['Email_Id' => $this->testEmail(), 'phoneNumber' => self::PHONE]);

        $this->assertSame([], $this->deliveredTo(), 'fail closed: never to the client');
    }

    public function test_switched_off_means_todays_behaviour(): void
    {
        config(['qa.enabled' => false]);
        $this->submit(['Email_Id' => $this->testEmail(), 'phoneNumber' => self::PHONE]);

        $this->assertSame([self::OWNER, self::CC], $this->deliveredTo()[0]);
        $this->assertSame([], $this->deliveredTo('qa'));
    }

    public function test_short_secret_keeps_test_mode_off(): void
    {
        config(['qa.secret' => 'short1']);
        $this->submit(['Email_Id' => 'qa+short1@company.test', 'phoneNumber' => self::PHONE]);

        $this->assertSame([self::OWNER, self::CC], $this->deliveredTo()[0]);
    }

    public function test_domain_rule_is_respected(): void
    {
        config(['qa.email_domain' => 'ourcompany.test']);
        $this->submit(['Email_Id' => $this->testEmail(), 'phoneNumber' => self::PHONE]); // @company.test

        $this->assertSame([self::OWNER, self::CC], $this->deliveredTo()[0]);
    }

    public function test_flag_does_not_carry_over_to_the_next_request(): void
    {
        $this->submit(['Email_Id' => $this->testEmail(), 'phoneNumber' => self::PHONE]);
        $this->submit(['Email_Id' => 'jane@gmail.test', 'phoneNumber' => '07123456789']);

        $this->assertSame([[self::OWNER, self::CC], ['jane@gmail.test', self::CC]], $this->deliveredTo());
        $this->assertFalse(QaTest::requestIsTest());
    }

    public function test_stripe_intent_refused_with_a_live_key_for_a_test_request(): void
    {
        $this->setEnv('STRIPE_PAY_CLIENT_SECRET', 'sk_live_notarealkey');
        $this->postJson('/api/payment/create', ['email' => $this->testEmail(), 'phone' => self::PHONE])
            ->assertStatus(409);
    }

    public function test_stripe_rule_does_not_touch_real_customers(): void
    {
        $this->setEnv('STRIPE_PAY_CLIENT_SECRET', 'sk_live_notarealkey');
        config(['qa.stripe_intent_paths' => ['qa-probe-submit']]);
        $this->submit(['Email_Id' => 'jane@gmail.test']); // not refused
    }

    public function test_postcode_stub_answers_from_saved_file(): void
    {
        config(['qa.postcode_stub' => true]);
        PostcodeStub::register();

        $saved = Http::get('http://services.3xsoftware.co.uk/search/bypostcode/xml?username=u&key=k&postcode=SW1A%201AA');
        $this->assertStringContainsString('Buckingham Palace', $saved->body());

        $other = Http::get('http://services.3xsoftware.co.uk/search/bypostcode/xml?postcode=M11AE');
        $this->assertStringContainsString('no saved answer', $other->body());
    }

    public function test_qa_api_is_hidden_without_the_token(): void
    {
        config(['qa.api_token' => str_repeat('t', 30)]);
        $this->getJson('/api/qa/status')->assertNotFound();
        $this->getJson('/api/qa/status', ['Authorization' => 'Bearer wrong-token-wrong-token-12'])->assertNotFound();
        $this->getJson('/api/qa/status', ['Authorization' => 'Bearer ' . str_repeat('t', 30)])
            ->assertOk()->assertJson(['enabled' => true, 'inbox_set' => true]);
    }

    public function test_secret_is_hidden_in_redact(): void
    {
        $this->assertSame('qa+•••-run42@company.test', QaTest::redact($this->testEmail()));
    }

    private function setEnv(string $key, string $value): void
    {
        putenv("{$key}={$value}");
        $_ENV[$key] = $value;
        $_SERVER[$key] = $value;
    }
}

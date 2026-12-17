<?php

namespace Tests\Feature\QaTestMode;

use App\QaTestMode\QaTest;
use Illuminate\Foundation\Testing\DatabaseTransactions;
use Illuminate\Routing\Middleware\ThrottleRequests;
use Illuminate\Support\Facades\Mail;
use PHPUnit\Framework\Attributes\DataProvider;
use Tests\TestCase;

/**
 * For each of the 12 controllers that send email, through its main submit route:
 *  1. a NORMAL submit still reaches the client's owner (QA test mode on, but not a test), and
 *  2. a TEST submit reaches only the QA inbox.
 * Plus: v2/AuthController (forgot-password) sends no email at all.
 *
 * These tests use real controllers, so they need a database with the real lead tables
 * (a copy of the staging database) and one real client to submit to. They are SKIPPED unless:
 *    QA_TEST_DB=true
 *    QA_TEST_CLIENT_ID=<an existing client id in that database>
 * Every test runs inside a database transaction that is rolled back, so no rows are kept.
 *
 * The payloads are a starting point taken from the fields each method reads. If a route
 * answers with an error, the test prints the response: adjust its payload in payloads().
 */
class ControllersReachOwnerTest extends TestCase
{
    use DatabaseTransactions;

    private const SECRET = 'Abc123SecretForTests9876';
    private const INBOX = 'qa-inbox@company.test';
    private const TEST_PHONE = '+447000000001';

    protected function setUp(): void
    {
        parent::setUp();
        if (!filter_var(env('QA_TEST_DB', false), FILTER_VALIDATE_BOOLEAN) || !env('QA_TEST_CLIENT_ID')) {
            $this->markTestSkipped('Needs a staging database copy: set QA_TEST_DB=true and QA_TEST_CLIENT_ID.');
        }
        config([
            'mail.default' => 'array',
            'mail.mailers.qa' => ['transport' => 'array'],
            'qa.enabled' => true,
            'qa.secret' => self::SECRET,
            'qa.email_domain' => '',
            'qa.phones' => [self::TEST_PHONE],
            'qa.inbox' => self::INBOX,
            'qa.mail_from' => 'qa-sender@company.test',
            'qa.store_copies' => false,
        ]);
        QaTest::endRequest();
        $this->withoutMiddleware(ThrottleRequests::class);
    }

    /** controller => [route, payload]. Contact fields are added by person(). */
    public static function payloads(): array
    {
        $quote = json_encode(['source' => 'qa-test']);

        return [
            'AcController' => ['/api/save-ac-quotes', ['quotedata' => $quote]],
            'ApiController' => ['/api/all_save_quote_email_send', ['action_name' => 'save_quote', 'items' => [], 'save_quote_recordid' => 0]],
            'AshpController' => ['/api/save-ashp-quotes', ['quotedata' => $quote]],
            'BatteryStorageController' => ['/api/save-baterystorage-quotes', ['quotedata' => $quote, 'products' => []]],
            'BoilerCoverPlanController' => ['/api/save-boiler-cover-plan-detail', ['quotedata' => $quote]],
            'BoilerRepairController' => ['/api/save-boiler-repair-detail', ['quotedata' => $quote]],
            'BookingOnlineServiceController' => ['/api/save-booking-online-detail', ['quotedata' => $quote, 'installation_date' => '2027-01-15', 'installation_time' => '10:00']],
            'EsurveyController' => ['/api/save-esurvey-detail', []],
            'EvController' => ['/api/save-ev-quotes', ['quotedata' => $quote]],
            'QuoteController' => ['/api/save-quotes', ['quotedata' => $quote, 'verticalCharges' => 0]],
            'RoofingController' => ['/api/save-roofing-quote', ['quotedata' => $quote]],
            'SolarController' => ['/api/save_solar_customer_data', ['quotedata' => $quote]],
        ];
    }

    public static function controllers(): array
    {
        return array_map(fn ($name) => [$name], array_combine(array_keys(self::payloads()), array_keys(self::payloads())));
    }

    /** The same person in every naming style the controllers use. */
    private function person(string $email, string $phone): array
    {
        $client = (string) env('QA_TEST_CLIENT_ID');

        return [
            'Client_id' => $client, 'client_id' => $client, 'clientid' => $client,
            'First_Name' => 'wbt', 'Last_Name' => 'support', 'firstname' => 'wbt', 'lastname' => 'support',
            'Email_Id' => $email, 'email' => $email,
            'phoneNumber' => $phone, 'phone' => $phone,
            'Post_Code' => 'SW1A 1AA', 'postcode' => 'SW1A 1AA',
            'Address' => '10 Downing Street, London', 'address' => '10 Downing Street, London',
            'submitted_domain' => 'qa-test.local',
        ];
    }

    private function deliveredTo(string $mailer): array
    {
        return Mail::mailer($mailer)->getSymfonyTransport()->messages()
            ->flatMap(fn ($sent) => array_map(fn ($a) => $a->getAddress(), $sent->getEnvelope()->getRecipients()))
            ->values()->all();
    }

    #[DataProvider('controllers')]
    public function test_normal_submit_still_reaches_the_owner(string $controller): void
    {
        [$route, $payload] = self::payloads()[$controller];
        $response = $this->postJson($route, $payload + $this->person('jane.realcustomer@example.test', '07123456789'));

        $sent = $this->deliveredTo('array');
        $this->assertNotEmpty($sent, "{$controller}: no email was sent. Response {$response->status()}: " . mb_substr($response->getContent(), 0, 400));
        $this->assertNotContains(self::INBOX, $sent, "{$controller}: a real submit went to the QA inbox");
        $this->assertSame([], $this->deliveredTo('qa'), "{$controller}: a real submit used the qa mailer");
    }

    #[DataProvider('controllers')]
    public function test_test_submit_reaches_only_the_qa_inbox(string $controller): void
    {
        [$route, $payload] = self::payloads()[$controller];
        $email = 'qa+' . self::SECRET . '-ctl@company.test';
        $response = $this->postJson($route, $payload + $this->person($email, self::TEST_PHONE));

        $this->assertSame([], $this->deliveredTo('array'), "{$controller}: a test submit reached the client mailer");
        $qa = $this->deliveredTo('qa');
        $this->assertNotEmpty($qa, "{$controller}: no test email was created. Response {$response->status()}: " . mb_substr($response->getContent(), 0, 400));
        $this->assertSame([self::INBOX], array_values(array_unique($qa)));
    }

    public function test_v2_forgot_password_sends_no_email(): void
    {
        $this->postJson('/api2/forgot-password', ['email' => 'nobody-qa-check@example.test']);

        $this->assertSame([], $this->deliveredTo('array'));
        $this->assertSame([], $this->deliveredTo('qa'));
    }
}

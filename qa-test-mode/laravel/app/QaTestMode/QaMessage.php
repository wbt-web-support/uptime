<?php

namespace App\QaTestMode;

use Illuminate\Database\Eloquent\Model;
use Illuminate\Support\Facades\Log;
use Symfony\Component\Mime\Email;
use Throwable;

/**
 * A saved copy of one test email, so the Funnel Tester can check it was created correctly.
 * Stored in its own table (qa_messages).
 */
class QaMessage extends Model
{
    protected $table = 'qa_messages';

    protected $guarded = [];

    protected $casts = [
        'original_to' => 'array',
        'original_cc' => 'array',
        'original_bcc' => 'array',
    ];

    /**
     * Save a copy. A failure here (for example the table doesn't exist yet) is only logged:
     * it never lets an email through to the client.
     */
    public static function capture(Email $email, array $original, string $sentTo, string $status, string $reason, string $runId): void
    {
        if (!config('qa.store_copies')) {
            return;
        }
        try {
            $text = $email->getTextBody();
            $html = $email->getHtmlBody();
            static::create([
                'run_id' => $runId !== '' ? $runId : null,
                'channel' => 'mail',
                'role' => self::role($original),
                'status' => $status,              // sent_to_qa_inbox or blocked
                'reason' => mb_substr($reason, 0, 250),
                'request_path' => app()->runningInConsole() ? 'console' : request()->path(),
                'original_to' => $original['to'],
                'original_cc' => $original['cc'],
                'original_bcc' => $original['bcc'],
                'sent_to' => $sentTo,             // the QA inbox, or '' when blocked
                'subject' => mb_substr((string) $email->getSubject(), 0, 500),
                'body_text' => is_string($text) ? $text : null,
                'body_html' => is_string($html) ? $html : null,
            ]);
        } catch (Throwable $e) {
            Log::warning('QA test mode: could not save a copy of a test email.', ['error' => $e->getMessage()]);
        }
    }

    /** customer = the test email was a recipient; otherwise it was for the owner (To) / admin (Cc). */
    private static function role(array $original): string
    {
        foreach ($original['to'] as $address) {
            if (QaTest::containsTestEmail($address)) {
                return 'customer';
            }
        }

        return 'owner';
    }

    /** The copy as the Funnel Tester sees it, with the secret hidden. */
    public function toTesterArray(): array
    {
        return [
            'id' => $this->id,
            'run_id' => $this->run_id,
            'channel' => $this->channel,
            'role' => $this->role,
            'status' => $this->status,
            'reason' => $this->reason,
            'request_path' => $this->request_path,
            'original_to' => array_map([QaTest::class, 'redact'], (array) $this->original_to),
            'original_cc' => array_map([QaTest::class, 'redact'], (array) $this->original_cc),
            'original_bcc' => array_map([QaTest::class, 'redact'], (array) $this->original_bcc),
            'sent_to' => $this->sent_to,
            'subject' => QaTest::redact($this->subject),
            'body_text' => QaTest::redact($this->body_text),
            'body_html' => QaTest::redact($this->body_html),
            'created_at' => optional($this->created_at)->toIso8601String(),
        ];
    }
}

<?php

namespace App\QaTestMode;

use Illuminate\Mail\Events\MessageSending;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\Mail;
use Symfony\Component\Mime\Address;
use Symfony\Component\Mime\Email;
use Throwable;

/**
 * The single gateway for email.
 *
 * Laravel fires MessageSending just before ANY email leaves the app, from any controller,
 * including the per-client SMTP set up with Config::set. Here:
 *  - Real email: we do nothing, it is sent exactly as today.
 *  - Test email (signals a, b, c, or d below): we cancel it on the client's SMTP, change every
 *    recipient (To, Cc, Bcc, Reply-To) to the QA inbox, send it through the separate "qa" mailer
 *    and keep a copy. The content stays exactly as built.
 *  - Test email that can't be routed safely: BLOCKED. It never falls back to the client.
 *
 * Signal (d), the body safety net: the secret test email in the recipients, subject or body.
 *
 * Return value: null = carry on sending (real email), false = cancel this send.
 */
class RouteTestMail
{
    public function handle(MessageSending $event): ?bool
    {
        if (!QaTest::enabled()) {
            return null; // Test mode off: exactly today's behaviour.
        }
        $email = $event->message;
        if (!$email instanceof Email) {
            return null;
        }

        $runId = '';
        $reason = '';
        if (QaTest::requestIsTest()) {
            $runId = QaTest::runId();
            $reason = QaTest::reason();
        }
        try {
            $found = $this->testEmailIn($email);
            if ($found !== null) {
                $runId = $runId !== '' ? $runId : $found;
                $reason = $reason !== '' ? $reason : 'test email in the message';
            }
        } catch (Throwable $e) {
            if ($reason === '') {
                // Not a test request and we couldn't read the email: treat it as real (today's behaviour).
                Log::warning('QA test mode: could not inspect an email, sent as normal.', ['error' => $e->getMessage()]);

                return null;
            }
        }
        if ($reason === '') {
            return null; // Real customer: send as normal.
        }

        try {
            $this->sendToQa($email, $reason, $runId);
        } catch (Throwable $e) {
            // Anything unexpected while handling a test email: block it, never let it through.
            Log::critical('QA test mode: test email BLOCKED after an error.', ['error' => $e->getMessage()]);
            QaMessage::capture($email, $this->recipients($email), '', 'blocked', 'error: ' . $e->getMessage(), $runId);
        }

        return false; // Never send a test email through the client's own mailer.
    }

    private function sendToQa(Email $email, string $reason, string $runId): void
    {
        $original = $this->recipients($email);
        $inbox = QaTest::inbox();
        $from = (string) config('qa.mail_from');

        if ($inbox === '' || !filter_var($from, FILTER_VALIDATE_EMAIL) || !$this->qaMailerConfigured()) {
            Log::critical('QA test mode: QA inbox, QA_MAIL_FROM or the qa mailer is not set up. Test email BLOCKED.', [
                'subject' => QaTest::redact((string) $email->getSubject()),
            ]);
            QaMessage::capture($email, $original, '', 'blocked', 'QA inbox or qa mailer not set up', $runId);

            return;
        }

        // Change every recipient to the QA inbox, and the sender to our QA sender.
        $originalFrom = implode(', ', array_map(fn (Address $a) => $a->getAddress(), $email->getFrom()));
        $headers = $email->getHeaders();
        foreach (['To', 'Cc', 'Bcc', 'Reply-To', 'Sender', 'Return-Path'] as $name) {
            $headers->remove($name);
        }
        $email->to($inbox);
        $email->from($from);
        $headers->addTextHeader('X-QA-Test', 'yes');
        $headers->addTextHeader('X-QA-Run', $runId !== '' ? $runId : '-');
        $headers->addTextHeader('X-QA-Original-To', QaTest::redact(implode(', ', $original['to'])) ?: '-');
        $headers->addTextHeader('X-QA-Original-Cc', QaTest::redact(implode(', ', $original['cc'])) ?: '-');
        $headers->addTextHeader('X-QA-Original-From', $originalFrom ?: '-');

        // Last safety check: nothing but the QA inbox may be left.
        foreach (array_merge(...array_values($this->recipients($email))) as $address) {
            if (strcasecmp($address, $inbox) !== 0) {
                Log::critical('QA test mode: LEAK prevented, a real recipient was left after the redirect. BLOCKED.');
                QaMessage::capture($email, $original, '', 'blocked', 'real recipient left after redirect', $runId);

                return;
            }
        }

        // Send through the separate qa mailer. This does not fire MessageSending again.
        Mail::mailer('qa')->getSymfonyTransport()->send($email);

        QaMessage::capture($email, $original, $inbox, 'sent_to_qa_inbox', $reason, $runId);
        Log::info('QA test mode: test email sent to the QA inbox instead of the client.', [
            'subject' => QaTest::redact((string) $email->getSubject()),
            'reason' => $reason,
            'run' => $runId,
        ]);
    }

    private function qaMailerConfigured(): bool
    {
        $mailer = (array) config('mail.mailers.qa', []);
        $transport = $mailer['transport'] ?? '';
        if ($transport === 'array' || $transport === 'log') {
            return true;
        }

        return $transport === 'smtp' && !empty($mailer['host']);
    }

    /** Looks for the secret test email in the recipients, subject and body. Returns the run id. */
    private function testEmailIn(Email $email): ?string
    {
        $parts = array_merge(...array_values($this->recipients($email)));
        $parts[] = (string) $email->getSubject();
        $text = $email->getTextBody();
        $html = $email->getHtmlBody();
        if (is_string($text)) {
            $parts[] = $text;
        }
        if (is_string($html)) {
            // Turn &#43; back into "+" and similar, so an encoded address is still found.
            $parts[] = html_entity_decode($html, ENT_QUOTES | ENT_HTML5);
        }

        return QaTest::findTestEmail(implode("\n", $parts));
    }

    /** @return array{to: string[], cc: string[], bcc: string[], reply_to: string[]} */
    private function recipients(Email $email): array
    {
        $list = fn (array $addresses) => array_values(array_map(fn (Address $a) => $a->getAddress(), $addresses));

        return [
            'to' => $list($email->getTo()),
            'cc' => $list($email->getCc()),
            'bcc' => $list($email->getBcc()),
            'reply_to' => $list($email->getReplyTo()),
        ];
    }
}

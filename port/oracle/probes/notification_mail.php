<?php
// Laravel's notifications::email (the app's markdown layout and `serveros` theme) for two
// MailMessages, HTML and text, for next/tests/fixtures/mail/notification_mail.json:
//   port/oracle/run.sh php port/oracle/probes/notification_mail.php > next/tests/fixtures/mail/notification_mail.json
require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
config(['app.url' => 'https://serveros.test', 'app.name' => 'ServerOS']);
use Illuminate\Mail\Markdown;
use Illuminate\Notifications\Messages\MailMessage;

$full = (new MailMessage)
    ->subject('Your server is back')
    ->greeting('Hi Ada,')
    ->line('**web-01** answered again after 5 minutes & 3 seconds.')
    ->line('See [the monitor](https://serveros.test/acme/monitors/7) for "details" <now>.')
    ->action('Open the machine', 'https://serveros.test/acme/machines/1?tab=overview&x=1')
    ->line('You get this because you watch it.')
    ->salutation('Thanks, the ServerOS team');
$plain = (new MailMessage)->line('Only one line.');

$out = [];
foreach (['full' => $full, 'plain' => $plain] as $name => $message) {
    $markdown = app(Markdown::class);
    $data = $message->data();
    $out[$name] = [
        'data' => $data,
        'html' => (string) $markdown->theme($message->theme ?: config('mail.markdown.theme', 'default'))->render($message->markdown, $data),
        'text' => (string) $markdown->renderText($message->markdown, $data),
    ];
}
echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE)."\n";

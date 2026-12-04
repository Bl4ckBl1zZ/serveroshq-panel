<?php
// TemplateGuide::for() for every template, for next/tests/fixtures/apps-deploy/template_guides.json:
// the whole page for a few templates that cover each branch, and a SHA-256 of
// json_encode(page) for every template.
//   port/oracle/run.sh php port/oracle/probes/apps_deploy_template_guide.php > next/tests/fixtures/apps-deploy/template_guides.json
require __DIR__.'/../../../vendor/autoload.php';
$app = require __DIR__.'/../../../bootstrap/app.php';
$app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
use App\Support\ServiceTemplates\ServiceTemplateCatalog;
use App\Support\ServiceTemplates\TemplateGuide;
$flags = JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_LINE_TERMINATORS;
$full = ['compose-file', 'custom-dockerfile', 'static-site', 'vite-spa', '2fauth', '7-days-to-die', 'activemq-artemis', 'adonisjs', 'dotnet', 'mailpit', 'postgres', 'supabase'];
$guides = [];
$sha256 = [];
foreach (app(ServiceTemplateCatalog::class)->all() as $template) {
    $guide = TemplateGuide::for($template);
    $sha256[$template->slug] = hash('sha256', json_encode($guide, $flags));
    if (in_array($template->slug, $full, true)) {
        $guides[$template->slug] = $guide;
    }
}
echo json_encode(['guides' => $guides, 'sha256' => $sha256], JSON_PRETTY_PRINT | $flags)."\n";

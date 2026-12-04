<?php
// Dumps the Carbon translation keys diffForHumans uses, for the app's locales.
$out = [];
foreach (['de', 'es', 'hi', 'zh_CN'] as $l) {
    $a = require __DIR__.'/../../../vendor/nesbot/carbon/src/Carbon/Lang/'.$l.'.php';
    foreach ($a as $k => $v) {
        if (preg_match('/^(a_)?(year|month|week|day|hour|minute|second|y|m|w|d|h|min|s)(_(ago|from_now|before|after))?$|^(ago|from_now|before|after)$/', $k)) {
            $out[$l][$k] = is_string($v) ? $v : '<<'.gettype($v).'>>';
        }
    }
}
echo json_encode($out, JSON_PRETTY_PRINT | JSON_UNESCAPED_UNICODE);

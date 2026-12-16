<?php
declare(strict_types=1);

header('Content-Type: text/html; charset=UTF-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

$timezone = 'Europe/Riga';
$configFile = __DIR__ . '/config.php';
if (is_file($configFile)) {
    $loaded = require $configFile;
    if (is_array($loaded) && !empty($loaded['timezone'])) {
        $timezone = (string) $loaded['timezone'];
    }
}
date_default_timezone_set($timezone);

$html = file_get_contents(__DIR__ . '/index.html');
if ($html === false) {
    http_response_code(500);
    echo 'index.html missing';
    exit;
}

$cacheFile = __DIR__ . '/cache/schedule.json';
if (is_file($cacheFile)) {
    $raw = @file_get_contents($cacheFile);
    $cached = is_string($raw) && $raw !== '' ? json_decode($raw, true) : null;
    if (is_array($cached) && !empty($cached['ok']) && !empty($cached['days'])) {
        $cached['serverTime'] = date('c');
        $cached['fromCache'] = true;
        $json = json_encode(
            $cached,
            JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_HEX_TAG | JSON_HEX_AMP
        );
        if (is_string($json)) {
            $json = str_replace(["\xe2\x80\xa8", "\xe2\x80\xa9"], ['\u2028', '\u2029'], $json);
            $inject = '<script>window.__INITIAL_SCHEDULE__=' . $json . ';</script>' . "\n  ";
            $html = str_replace('<script src="app.js"></script>', $inject . '<script src="app.js"></script>', $html);
        }
    }
}

echo $html;

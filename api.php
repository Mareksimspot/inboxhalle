<?php
declare(strict_types=1);

header('Content-Type: application/json; charset=UTF-8');
header('Cache-Control: no-store, no-cache, must-revalidate, max-age=0');
header('Pragma: no-cache');

$defaults = [
    'sheet_id' => '1AjRwSlwabe-pCw1wnOAZYcFpzS7y8dVwNXIg2juEgYw',
    'gid' => '762440128',
    'cache_ttl' => 120,
    'http_timeout' => 10,
    'timezone' => 'Europe/Riga',
];

$configFile = __DIR__ . '/config.php';
$config = $defaults;
if (is_file($configFile)) {
    $loaded = require $configFile;
    if (is_array($loaded)) {
        $config = array_merge($defaults, $loaded);
    }
}

date_default_timezone_set((string) $config['timezone']);

$cacheDir = __DIR__ . '/cache';
$cacheFile = $cacheDir . '/schedule.json';
$cacheTtl = max(15, (int) $config['cache_ttl']);
$forceRefresh = isset($_GET['refresh']) && $_GET['refresh'] === '1';

function read_cache(string $path): ?array {
    if (!is_file($path)) {
        return null;
    }
    $raw = @file_get_contents($path);
    if ($raw === false || $raw === '') {
        return null;
    }
    $data = json_decode($raw, true);
    return is_array($data) ? $data : null;
}

function write_cache(string $dir, string $path, array $data): void {
    if (!is_dir($dir)) {
        @mkdir($dir, 0755, true);
    }
    if (!is_dir($dir) || !is_writable($dir)) {
        return;
    }
    $json = json_encode($data, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    if ($json === false) {
        return;
    }
    $tmp = @tempnam($dir, 'sched_');
    if ($tmp === false) {
        return;
    }
    if (@file_put_contents($tmp, $json) !== false) {
        @chmod($tmp, 0644);
        @rename($tmp, $path);
    } else {
        @unlink($tmp);
    }
}

function fetch_url(string $url, int $timeout): ?string {
    if (function_exists('curl_init')) {
        $ch = curl_init($url);
        curl_setopt_array($ch, [
            CURLOPT_RETURNTRANSFER => true,
            CURLOPT_FOLLOWLOCATION => true,
            CURLOPT_MAXREDIRS => 5,
            CURLOPT_CONNECTTIMEOUT => $timeout,
            CURLOPT_TIMEOUT => $timeout,
            CURLOPT_USERAGENT => 'InboxhalleSignage/1.0',
            CURLOPT_SSL_VERIFYPEER => true,
        ]);
        $body = curl_exec($ch);
        $code = (int) curl_getinfo($ch, CURLINFO_HTTP_CODE);
        curl_close($ch);
        if (is_string($body) && $body !== '' && $code >= 200 && $code < 300) {
            return $body;
        }
        return null;
    }

    $ctx = stream_context_create([
        'http' => [
            'method' => 'GET',
            'timeout' => $timeout,
            'header' => "User-Agent: InboxhalleSignage/1.0\r\n",
            'follow_location' => 1,
        ],
    ]);
    $body = @file_get_contents($url, false, $ctx);
    return is_string($body) && $body !== '' ? $body : null;
}

function parse_csv_rows(string $csv): array {
    // Strip UTF-8 BOM if present
    $csv = preg_replace('/^\xEF\xBB\xBF/', '', $csv);
    $fh = fopen('php://temp', 'r+');
    fwrite($fh, $csv);
    rewind($fh);
    $rows = [];
    while (($row = fgetcsv($fh, 0, ',', '"', '')) !== false) {
        $rows[] = $row;
    }
    fclose($fh);
    return $rows;
}

function lv_month_number(string $text): ?int {
    $map = [
        'janv' => 1,
        'febr' => 2,
        'mart' => 3,
        'apr[īi]l' => 4,
        'maij' => 5,
        'j[ūu]nij' => 6,
        'j[ūu]lij' => 7,
        'august' => 8,
        'septemb' => 9,
        'oktob' => 10,
        'novemb' => 11,
        'decemb' => 12,
    ];
    foreach ($map as $pattern => $num) {
        if (preg_match('/' . $pattern . '/iu', $text) === 1) {
            return $num;
        }
    }
    return null;
}

function lv_month_name(int $month): string {
    $names = [
        1 => 'janvāris', 2 => 'februāris', 3 => 'marts', 4 => 'aprīlis',
        5 => 'maijs', 6 => 'jūnijs', 7 => 'jūlijs', 8 => 'augusts',
        9 => 'septembris', 10 => 'oktobris', 11 => 'novembris', 12 => 'decembris',
    ];
    return $names[$month] ?? '';
}

function parse_day_header(string $raw, int $index): array {
    $header = trim(preg_replace('/\s+/u', ' ', $raw));
    $weekday = '';
    $dateLabel = '';
    $dayNum = null;
    $monthNum = null;

    if (strpos($header, ',') !== false) {
        [$weekdayPart, $datePart] = array_map('trim', explode(',', $header, 2));
        $weekday = $weekdayPart;
        $dateLabel = $datePart;
    } else {
        $weekday = $header;
    }

    $dateSource = $dateLabel !== '' ? $dateLabel : $header;
    if (preg_match('/(\d{1,2})\s*\.\s*(\d{1,2})/', $dateSource, $m)) {
        $dayNum = (int) $m[1];
        $monthNum = (int) $m[2];
    } elseif (preg_match('/(\d{1,2})\s*\./', $dateSource, $m)) {
        $dayNum = (int) $m[1];
        $monthNum = lv_month_number($dateSource);
    }

    if ($dayNum !== null && $monthNum !== null) {
        $dateLabel = $dayNum . '. ' . lv_month_name($monthNum);
    } elseif ($dateLabel !== '') {
        // Normalize "7.decembris" -> "7. decembris"
        $dateLabel = preg_replace('/(\d+)\.(\p{L})/u', '$1. $2', $dateLabel);
    }

    return [
        'index' => $index,
        'raw' => $header,
        'weekday' => $weekday,
        'dateLabel' => $dateLabel,
        'dayNum' => $dayNum,
        'monthNum' => $monthNum,
        'slots' => [],
    ];
}

function parse_time_ranges(string $raw): array {
    $clean = trim($raw);
    if ($clean === '') {
        return ['display' => [], 'ranges' => []];
    }
    $ranges = [];
    $display = [];
    if (preg_match_all('/(\d{1,2})[:.](\d{2})\s*[-–—]\s*(\d{1,2})[:.](\d{2})/u', $clean, $matches, PREG_SET_ORDER)) {
        foreach ($matches as $m) {
            $sh = (int) $m[1];
            $sm = (int) $m[2];
            $eh = (int) $m[3];
            $em = (int) $m[4];
            $startMin = $sh * 60 + $sm;
            $endMin = $eh * 60 + $em;
            if ($endMin <= $startMin) {
                $endMin += 1440;
            }
            $label = sprintf('%02d:%02d – %02d:%02d', $sh, $sm, $eh, $em);
            $display[] = $label;
            $ranges[] = ['start' => $startMin, 'end' => $endMin, 'label' => $label];
        }
    } else {
        $normalized = trim(preg_replace('/\s+/u', ' ', $clean));
        $display[] = $normalized;
    }

    return ['display' => $display, 'ranges' => $ranges];
}

function build_week_range(array $days): string {
    $first = null;
    $last = null;
    foreach ($days as $d) {
        if ($d['dayNum'] !== null && $d['monthNum'] !== null) {
            if ($first === null) {
                $first = $d;
            }
            $last = $d;
        }
    }
    if ($first === null || $last === null) {
        return '';
    }
    if ($first['monthNum'] === $last['monthNum']) {
        return $first['dayNum'] . '. – ' . $last['dayNum'] . '. ' . lv_month_name((int) $first['monthNum']);
    }
    return $first['dayNum'] . '. ' . lv_month_name((int) $first['monthNum'])
        . ' – ' . $last['dayNum'] . '. ' . lv_month_name((int) $last['monthNum']);
}

function parse_schedule(string $csv): ?array {
    $rows = parse_csv_rows($csv);
    if (count($rows) < 2) {
        return null;
    }

    // Locate the header row (first row with at least 3 weekday/date headers in even columns)
    $headerRowIdx = 0;
    foreach ($rows as $idx => $row) {
        $nonEmptyEven = 0;
        for ($c = 0; $c < 14; $c += 2) {
            if (isset($row[$c]) && trim((string) $row[$c]) !== '') {
                $nonEmptyEven++;
            }
        }
        if ($nonEmptyEven >= 3) {
            $headerRowIdx = $idx;
            break;
        }
    }

    $headerRow = $rows[$headerRowIdx];
    $dayCount = 7;
    $days = [];
    for ($d = 0; $d < $dayCount; $d++) {
        $col = $d * 2;
        $days[] = parse_day_header((string) ($headerRow[$col] ?? ''), $d);
    }

    // Collect data rows after the header, trimming trailing completely empty rows
    $dataRows = array_slice($rows, $headerRowIdx + 1);
    $lastNonEmpty = -1;
    foreach ($dataRows as $rIdx => $row) {
        for ($c = 0; $c < $dayCount * 2; $c++) {
            if (isset($row[$c]) && trim((string) $row[$c]) !== '') {
                $lastNonEmpty = $rIdx;
                break;
            }
        }
    }
    if ($lastNonEmpty < 0) {
        return null;
    }
    $dataRows = array_slice($dataRows, 0, $lastNonEmpty + 1);

    foreach ($dataRows as $rIdx => $row) {
        for ($d = 0; $d < $dayCount; $d++) {
            $timeRaw = trim((string) ($row[$d * 2] ?? ''));
            $eventRaw = trim((string) ($row[$d * 2 + 1] ?? ''));
            $eventClean = trim(preg_replace('/\s+/u', ' ', $eventRaw));
            $parsedTime = parse_time_ranges($timeRaw);

            $days[$d]['slots'][] = [
                'row' => $rIdx,
                'empty' => ($timeRaw === '' && $eventClean === ''),
                'timeLines' => $parsedTime['display'],
                'ranges' => $parsedTime['ranges'],
                'event' => $eventClean,
            ];
        }
    }

    return [
        'ok' => true,
        'weekRange' => build_week_range($days),
        'rowCount' => count($dataRows),
        'days' => $days,
        'fetchedAt' => gmdate('c'),
        'serverTime' => date('c'),
        'stale' => false,
    ];
}

// Serve fresh cache if still within TTL
$cached = read_cache($cacheFile);
if (!$forceRefresh && $cached !== null && is_file($cacheFile)) {
    $age = time() - (int) @filemtime($cacheFile);
    if ($age >= 0 && $age < $cacheTtl) {
        $cached['serverTime'] = date('c');
        $cached['fromCache'] = true;
        echo json_encode($cached, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
        exit;
    }
}

$csvUrl = sprintf(
    'https://docs.google.com/spreadsheets/d/%s/pub?gid=%s&single=true&output=csv',
    rawurlencode((string) $config['sheet_id']),
    rawurlencode((string) $config['gid'])
);

$csv = fetch_url($csvUrl, (int) $config['http_timeout']);
$schedule = is_string($csv) ? parse_schedule($csv) : null;

if ($schedule !== null) {
    write_cache($cacheDir, $cacheFile, $schedule);
    $schedule['fromCache'] = false;
    echo json_encode($schedule, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

if ($cached !== null) {
    $cached['stale'] = true;
    $cached['fromCache'] = true;
    $cached['serverTime'] = date('c');
    echo json_encode($cached, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    exit;
}

http_response_code(502);
echo json_encode([
    'ok' => false,
    'error' => 'Neizdevās ielādēt grafiku no Google Sheets.',
    'serverTime' => date('c'),
], JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);

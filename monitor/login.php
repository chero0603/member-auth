<?php
// XServer の Cron 用。専用の非公開ディレクトリに url と一緒に置く。
declare(strict_types=1);

if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

umask(0077);
ini_set('display_errors', '0');
ini_set('log_errors', '0');
set_error_handler(static function (): never {
    throw new RuntimeException();
});

function probe(string $url): string
{
    // 管理者が設定した固定の HTTPS Origin のみ。資格情報・クエリ・別パスは禁止。
    if (!preg_match('~\Ahttps://([a-zA-Z0-9.-]+)(?::[0-9]{1,5})?/\z~', $url, $match)
        || !filter_var($match[1], FILTER_VALIDATE_DOMAIN, FILTER_FLAG_HOSTNAME)
        || !filter_var($url, FILTER_VALIDATE_URL)) {
        throw new RuntimeException();
    }

    $body = '';
    $request = curl_init($url);
    curl_setopt_array($request, [
        CURLOPT_HTTPGET => true,
        CURLOPT_PROXY => '',
        CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_SSL_VERIFYPEER => true,
        CURLOPT_SSL_VERIFYHOST => 2,
        CURLOPT_CONNECTTIMEOUT => 3,
        CURLOPT_TIMEOUT => 8,
        CURLOPT_WRITEFUNCTION => static function ($handle, string $chunk) use (&$body): int {
            if (strlen($body) + strlen($chunk) > 262144) {
                return 0;
            }
            $body .= $chunk;
            return strlen($chunk);
        },
    ]);
    if (curl_exec($request) === false) {
        return match (curl_errno($request)) {
            28 => 'timeout',
            35, 60 => 'tls',
            default => 'transport',
        };
    }
    if (curl_getinfo($request, CURLINFO_RESPONSE_CODE) !== 200) {
        return 'http';
    }

    $html = new DOMDocument();
    if (!$html->loadHTML('<?xml encoding="UTF-8">' . $body, LIBXML_NONET | LIBXML_NOERROR | LIBXML_NOWARNING)) {
        return 'title';
    }
    $title = trim($html->getElementsByTagName('title')->item(0)?->textContent ?? '');
    return $title === 'ログイン・会員登録' || str_starts_with($title, 'ログイン・会員登録｜') ? 'ok' : 'title';
}

try {
    $lock = fopen(__DIR__ . '/lock', 'c');
    if (!flock($lock, LOCK_EX | LOCK_NB, $busy)) {
        if ($busy) {
            exit;
        }
        throw new RuntimeException();
    }

    $file = __DIR__ . '/state.json';
    $state = is_file($file) ? json_decode(file_get_contents($file), true, flags: JSON_THROW_ON_ERROR)
                            : ['time' => 0, 'failures' => 0, 'alerted' => false];
    if (!is_int($state['time']) || !is_int($state['failures']) || !is_bool($state['alerted'])) {
        throw new RuntimeException();
    }
    if ($argc === 2 && $argv[1] === '--heartbeat') {
        $age = time() - $state['time'];
        echo $age >= 0 && $age <= 1500 ? "login monitor active\n" : "login monitor stale\n";
        exit;
    }
    if ($argc !== 1) {
        throw new RuntimeException();
    }

    $result = probe(trim(file_get_contents(__DIR__ . '/url')));
    $failures = $result === 'ok' ? 0 : min(2, $state['failures'] + 1);
    $alerted = $failures === 2;
    $time = time();
    $json = json_encode(compact('time', 'result', 'failures', 'alerted'), JSON_THROW_ON_ERROR);
    if (file_put_contents($file . '.tmp', $json) !== strlen($json) || !rename($file . '.tmp', $file)) {
        throw new RuntimeException();
    }
    if ($alerted !== $state['alerted']) {
        echo $alerted ? "login down: $result\n" : "login recovered\n";
    }
} catch (Throwable) {
    echo "login monitor error\n";
    exit(1);
}

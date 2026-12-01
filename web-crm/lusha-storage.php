<?php
declare(strict_types=1);

// A sibling of the site's public document root survives web bundle deployments.
function hostedLushaSettings(?string $candidate, bool $replace): ?array {
    $root = realpath($_SERVER['DOCUMENT_ROOT']);
    if (!$root || dirname($root) === $root) throw new RuntimeException();
    $dir = dirname($root).'/.lef-crm-private';
    if (!is_dir($dir) && !@mkdir($dir, 0700) && !is_dir($dir)) throw new RuntimeException();
    $file = $dir.'/lusha.json';
    $lock = @fopen($dir.'/lusha.lock', 'c');
    if (!$lock) throw new RuntimeException();
    $temp = null;
    try {
        if (!flock($lock, $candidate === null ? LOCK_SH : LOCK_EX)) throw new RuntimeException();
        clearstatcache(true, $file);
        if (is_file($file) && !$replace) {
            $stored = json_decode(file_get_contents($file), true, 512, JSON_THROW_ON_ERROR);
            if (empty($stored['key']) || empty($stored['revision'])) throw new RuntimeException();
            return $stored;
        }
        if ($candidate === null) return null;
        $stored = ['key' => $candidate, 'revision' => bin2hex(random_bytes(16))];
        $json = json_encode($stored, JSON_THROW_ON_ERROR);
        $temp = tempnam($dir, 'lusha-');
        if (!$temp || dirname($temp) !== realpath($dir) || !chmod($temp, 0600) ||
            file_put_contents($temp, $json) !== strlen($json) || !rename($temp, $file)) throw new RuntimeException();
        $temp = null;
        return $stored;
    } finally {
        if ($temp && file_exists($temp)) unlink($temp);
        fclose($lock);
    }
}

<?php
declare(strict_types=1);

// The publishable key authenticates the project. Every CRM request uses the owner's user token.
const PROJECT = 'https://nkhujuqjnbzsfqyqfndc.supabase.co';
const PUBLIC_KEY = 'sb_publishable_hiUnHo7PidpGYrl6WYvF3Q_n4CVi2nx';
const OWNER = '7c17efbe-d8bf-4012-96b5-5d9a29968fcb';
header('Cache-Control: no-store');
header('Content-Type: application/json');
header('X-Content-Type-Options: nosniff');
function finish(int $status, array $data): never {
    http_response_code($status);
    echo json_encode($data);
    exit;
}
if ($_SERVER['REQUEST_METHOD'] !== 'POST' || ($_SERVER['HTTP_X_LEF_CRM'] ?? '') !== '1') {
    finish(403, ['error' => 'Open the CRM to continue.']);
}
ini_set('session.use_strict_mode', '1');
session_name('lef_web_crm');
session_set_cookie_params(['secure' => true, 'httponly' => true, 'samesite' => 'Strict', 'path' => '/']);
session_start();
function upstream(string $path, string $method, ?array $body, string $token = '', string $prefer = ''): array {
    $headers = ['apikey: '.PUBLIC_KEY, 'Content-Type: application/json'];
    if ($token !== '') $headers[] = 'Authorization: Bearer '.$token;
    if ($prefer !== '') $headers[] = 'Prefer: '.$prefer;
    $curl = curl_init(PROJECT.$path);
    curl_setopt_array($curl, [
        CURLOPT_HTTPHEADER => $headers, CURLOPT_CUSTOMREQUEST => $method,
        CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_TIMEOUT => 20
    ]);
    if ($body !== null) curl_setopt($curl, CURLOPT_POSTFIELDS, json_encode($body));
    $raw = curl_exec($curl);
    if ($raw === false) finish(502, ['error' => 'CRM connection failed. Refresh before retrying a save.']);
    $size = curl_getinfo($curl, CURLINFO_HEADER_SIZE);
    return [curl_getinfo($curl, CURLINFO_RESPONSE_CODE), substr($raw, $size), substr($raw, 0, $size)];
}
function authenticate(string $grant, array $credentials): void {
    [$status, $raw] = upstream('/auth/v1/token?grant_type='.$grant, 'POST', $credentials);
    $data = json_decode($raw, true);
    if ($status !== 200 || ($data['user']['id'] ?? '') !== OWNER || empty($data['user']['email_confirmed_at'])) {
        $_SESSION = [];
        finish(401, ['error' => 'Sign in with your CRM account.']);
    }
    session_regenerate_id(true);
    $_SESSION['token'] = $data['access_token'];
    $_SESSION['refresh'] = $data['refresh_token'];
    $_SESSION['expires'] = time() + $data['expires_in'];
}
function crmTool(string $name, array $args, string $token): ?array {
    [$status, $raw] = upstream('/functions/v1/lef-crm-mcp', 'POST', [
        'jsonrpc' => '2.0', 'id' => bin2hex(random_bytes(12)), 'method' => 'tools/call',
        'params' => ['name' => $name, 'arguments' => $args],
    ], $token);
    $result = json_decode($raw, true)['result'] ?? [];
    $data = json_decode($result['content'][0]['text'] ?? '', true);
    return $status === 200 && empty($result['isError']) && is_array($data) ? $data : null;
}
$input = json_decode(file_get_contents('php://input'), true);
if (!is_array($input)) finish(400, ['error' => 'Invalid request.']);
$action = $input['action'] ?? '';
$authorization = $_SERVER['HTTP_AUTHORIZATION'] ?? $_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? '';
$extension = $authorization !== '';
if ($extension) {
    if (!in_array($action, ['lusha-settings', 'migrate-lusha-settings', 'lusha-provider'], true)) {
        finish(403, ['error' => 'Unsupported extension operation.']);
    }
    if (!preg_match('/^Bearer ([A-Za-z0-9._-]+)$/D', $authorization, $match)) finish(401, ['error' => 'Sign in to LEF.']);
    [$status, $raw] = upstream('/auth/v1/user', 'GET', null, $match[1]);
    $owner = json_decode($raw, true);
    if ($status !== 200 || ($owner['id'] ?? '') !== OWNER || empty($owner['email_confirmed_at'])) {
        finish(401, ['error' => 'Sign in with your CRM account.']);
    }
}
if ($action === 'login') {
    authenticate('password', ['email' => $input['email'] ?? '', 'password' => $input['password'] ?? '']);
}
if ($action === 'logout') {
    $token = $_SESSION['token'] ?? '';
    session_destroy();
    if ($token !== '') upstream('/auth/v1/logout?scope=local', 'POST', null, $token);
    finish(200, ['signedIn' => false]);
}
if (!$extension && empty($_SESSION['refresh'])) finish(401, ['error' => 'Please sign in.']);
if (!$extension && $_SESSION['expires'] <= time()+45) authenticate('refresh_token', ['refresh_token' => $_SESSION['refresh']]);
if ($action === 'login' || $action === 'session') finish(200, ['userId' => OWNER]);
if ($action === 'manual-whatsapp') {
    $token = $_SESSION['token'];
    session_write_close();
    $curl = curl_init('https://campaigns.lef.tec.br/api/manual-whatsapp');
    curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 20,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer '.$token],
        CURLOPT_POSTFIELDS => json_encode($input['request'] ?? [])]);
    $raw = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    $data = is_string($raw) ? json_decode($raw, true) : null;
    if (!is_array($data) || $status < 200 || $status > 599) finish(502, ['error' => 'WhatsApp service unavailable.']);
    finish($status, $data);
}
if ($action === 'lookup-profile' || $action === 'capture-profile') {
    $url = $input['url'] ?? '';
    if (!is_string($url) || strlen($url) > 2000 ||
        !preg_match('~^https://www\.linkedin\.com/in/(?:[a-zA-Z0-9_-]|%[a-fA-F0-9]{2})+/$~D', $url)) {
        finish(400, ['error' => 'Enter a LinkedIn person profile URL.']);
    }
    $token = $_SESSION['token'];
    session_write_close();
    $variants = [];
    foreach ([$url, str_replace('www.linkedin.com/', 'br.linkedin.com/', $url)] as $profile) {
        foreach ([$profile, preg_replace_callback('/%[a-f0-9]{2}/i', fn($m) => strtoupper($m[0]), $profile),
                  preg_replace_callback('/%[a-f0-9]{2}/i', fn($m) => strtolower($m[0]), $profile)] as $variant) {
            $variants[] = $variant;
            $variants[] = rtrim($variant, '/');
        }
    }
    $query = http_build_query([
        'uuid' => 'eq.'.OWNER, 'select' => 'linkedin_url,full_name',
        'linkedin_url' => 'in.('.implode(',', array_unique($variants)).')'
    ]);
    [$status, $raw] = upstream('/rest/v1/linkedin_invitations?'.$query, 'GET', null, $token);
    $rows = json_decode($raw, true);
    if ($status !== 200 || !is_array($rows)) finish(502, ['error' => 'Could not check the profile. Try again.']);
    if ($rows || $action === 'lookup-profile') finish(200, ['matches' => $rows]);
    $name = $input['name'] ?? '';
    if (($input['confirmed'] ?? false) !== true || !is_string($name) || trim($name) === '') {
        finish(400, ['error' => 'Confirm the name before saving.']);
    }
    $data = crmTool('create_contact', ['linkedin_url' => $url, 'full_name' => trim($name), 'confirmed' => true], $token);
    if (!empty($data['created']) && !empty($data['contact']['id'])) finish(200, ['created' => true]);
    if (!empty($data['duplicate_candidates'])) finish(200, ['matches' => $data['duplicate_candidates']]);
    finish(502, ['error' => 'Save could not be confirmed. Reopen this profile to check before retrying.']);
}
if ($action === 'create-company') {
    $name = $input['name'] ?? '';
    if (($input['confirmed'] ?? false) !== true || !is_string($name) || trim($name) === '' || strlen($name) > 2000) {
        finish(400, ['error' => 'Confirm the company name before saving.']);
    }
    $token = $_SESSION['token'];
    session_write_close();
    $data = crmTool('create_company', ['name' => trim($name), 'confirmed' => true], $token);
    if (empty($data['company']['company_id'])) finish(502, ['error' => 'Could not confirm the company save.']);
    finish(200, ['company' => $data['company'], 'created' => $data['created'] ?? false]);
}
function findCompanyProfile(string $url, string $token): ?array {
    $variants = [];
    foreach (['www.linkedin.com', 'br.linkedin.com', 'linkedin.com'] as $host) {
        $profile = str_replace('www.linkedin.com', $host, $url);
        $variants[] = $profile;
        $variants[] = rtrim($profile, '/');
    }
    $query = http_build_query([
        'select' => 'company_id,company_name,linkedin_id,archived',
        'linkedin_id' => 'in.('.implode(',', $variants).')',
        'limit' => 2,
    ]);
    [$status, $raw] = upstream('/rest/v1/company?'.$query, 'GET', null, $token);
    $rows = json_decode($raw, true);
    if ($status !== 200 || !is_array($rows)) finish(502, ['error' => 'Could not check the company. Try again.']);
    if (count($rows) > 1) finish(409, ['error' => 'Several companies use this LinkedIn link. Review them in Companies.']);
    if (!empty($rows[0]['archived'])) finish(409, ['error' => 'This LinkedIn page belongs to an archived company.']);
    return $rows[0] ?? null;
}
if ($action === 'lookup-company-profile' || $action === 'capture-company-profile') {
    $url = $input['url'] ?? '';
    if (!is_string($url) || strlen($url) > 500 ||
        !preg_match('~^https://www\.linkedin\.com/(?:company|school)/(?:[a-zA-Z0-9_-]|%[a-fA-F0-9]{2})+/$~D', $url)) {
        finish(400, ['error' => 'Enter a LinkedIn company or school URL.']);
    }
    $token = $_SESSION['token'];
    session_write_close();
    $company = findCompanyProfile($url, $token);
    if ($action === 'lookup-company-profile') finish(200, ['company' => $company]);
    if (($input['confirmed'] ?? false) !== true) finish(400, ['error' => 'Confirm before saving.']);

    $personId = $input['personId'] ?? '';
    if (!is_string($personId) || ($personId !== '' &&
        !preg_match('/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iD', $personId))) {
        finish(400, ['error' => 'Select a valid person before linking a company.']);
    }
    $personCompanyId = null;
    if ($personId !== '') {
        $target = 'id=eq.'.$personId.'&uuid=eq.'.OWNER;
        [$status, $raw] = upstream('/rest/v1/linkedin_invitations?'.$target.'&select=id,company_id', 'GET', null, $token);
        $person = json_decode($raw, true)[0] ?? null;
        if ($status !== 200) finish(502, ['error' => 'Could not check the person. Try again.']);
        if (!$person) finish(404, ['error' => 'Person not found.']);
        $personCompanyId = $person['company_id'];
        if ($personCompanyId !== null && $personCompanyId !== ($company['company_id'] ?? null)) {
            finish(409, ['error' => 'This person already has a linked company. Reopen the person to review it.']);
        }
    }

    $created = false;
    if (!$company) {
        $name = $input['name'] ?? '';
        if (!is_string($name) || trim($name) === '' || strlen($name) > 2000) {
            finish(400, ['error' => 'Enter the company name.']);
        }
        [$status, $raw] = upstream('/rest/v1/company?on_conflict=linkedin_id', 'POST', [
            'company_name' => trim($name), 'linkedin_id' => $url, 'archived' => false, 'owner_user_id' => OWNER,
        ], $token, 'resolution=ignore-duplicates,return=representation');
        if ($status !== 201) finish(502, ['error' => 'Could not save the company. Reopen its link before retrying.']);
        $company = json_decode($raw, true)[0] ?? null;
        $created = $company !== null;
        $company ??= findCompanyProfile($url, $token);
        if (!$company) finish(502, ['error' => 'Could not confirm the company save.']);
    }
    if ($personId !== '' && $personCompanyId === null) {
        [$status, $raw] = upstream('/rest/v1/linkedin_invitations?'.$target.'&company_id=is.null&select=id,company_id', 'PATCH', [
            'company_id' => $company['company_id'], 'company' => $company['company_name'],
        ], $token, 'return=representation');
        $updated = json_decode($raw, true)[0] ?? null;
        if ($status !== 200 || ($updated['company_id'] ?? null) !== $company['company_id']) {
            finish(409, ['error' => 'The company is saved. Reopen the person to check its company before retrying.']);
        }
    }
    finish(200, ['company' => $company, 'created' => $created]);
}
if (in_array($action, ['lusha-settings', 'save-lusha-settings', 'migrate-lusha-settings', 'lusha-provider'], true)) {
    require_once __DIR__.'/lusha-storage.php';
    $save = $action === 'save-lusha-settings' || $action === 'migrate-lusha-settings';
    $candidate = $save ? ($input['key'] ?? '') : ($_SESSION['lusha_key'] ?? null);
    if ($candidate !== null && (!is_string($candidate) || !preg_match('/^[!-~]{1,512}$/D', $candidate))) {
        finish(400, ['error' => 'Enter a valid Lusha API key.']);
    }
    try {
        $lusha = hostedLushaSettings($candidate, $action === 'save-lusha-settings');
    } catch (Throwable $e) {
        finish(503, ['error' => 'Hostinger could not access the saved Lusha settings.']);
    }
    unset($_SESSION['lusha_key'], $_SESSION['lusha_revision']);
    if ($action !== 'lusha-provider') finish(200, ['configured' => $lusha !== null, 'revision' => $lusha['revision'] ?? null]);
}
if ($action === 'lusha-crm') {
    $name = $input['name'] ?? '';
    $args = $input['args'] ?? [];
    $id = $args['contact_id'] ?? '';
    if (!is_string($id) || !preg_match('/^[0-9a-f-]{36}$/iD', $id)) finish(400, ['error' => 'Select a saved person.']);
    if ($name === 'get_contact_context') {
        $args = ['contact_id' => $id, 'interaction_limit' => 1];
    } elseif ($name === 'update_contact' && ($args['confirmed'] ?? false) === true) {
        $args = array_intersect_key($args, array_flip(['contact_id','confirmed','phone','email']));
    } else finish(400, ['error' => 'Unsupported contact operation.']);
    $token = $_SESSION['token'];
    session_write_close();
    $data = crmTool($name, $args, $token);
    if (empty($data['contact'])) finish(502, ['error' => 'Could not verify the CRM contact.']);
    finish(200, $data);
}
if ($action === 'lusha-provider') {
    $key = $lusha['key'] ?? '';
    if (!$key) finish(400, ['error' => 'Save your Lusha API key in Configuration first.']);
    $op = $input['operation'] ?? '';
    $body = $input['body'] ?? [];
    if ($op === 'search' && count($body['contacts'] ?? []) === 1) {
        $body = ['contacts' => [$body['contacts'][0]], 'options' => ['includePartialProfiles' => false]];
    } elseif ($op === 'enrich' && count($body['ids'] ?? []) === 1 && !empty($body['reveal'])
            && !array_diff($body['reveal'], ['phones','emails'])) {
        $body = ['ids' => [$body['ids'][0]], 'reveal' => $body['reveal'], 'waterfallEnabled' => false];
    } else finish(400, ['error' => 'Invalid Lusha lookup.']);
    session_write_close();
    $curl = curl_init('https://api.lusha.com/v3/contacts/'.$op);
    curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 25,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json','api_key: '.$key], CURLOPT_POSTFIELDS => json_encode($body)]);
    $raw = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    $data = is_string($raw) ? json_decode($raw,true) : null;
    if ($status < 200 || $status >= 300 || !is_array($data)) {
        $errors = [401=>'Check your Lusha API key.',402=>'Insufficient Lusha credits.',403=>'Check your Lusha API access.',429=>'Lusha rate limit reached.'];
        finish(502, ['error' => $errors[$status] ?? 'Lusha request could not be confirmed. Check usage before retrying.']);
    }
    finish(200, $data);
}
if ($action === 'ai-settings') {
    finish(200, ['configured' => !empty($_SESSION['openai_key']), 'model' => $_SESSION['model'] ?? 'gpt-4.1']);
}
if ($action === 'save-ai-settings') {
    $key = trim($input['key'] ?? '') ?: ($_SESSION['openai_key'] ?? '');
    $model = trim($input['model'] ?? '');
    if (!$key || strlen($key) > 512 || preg_match('/\s/', $key)) finish(400, ['error' => 'Enter a valid OpenAI API key.']);
    if (!preg_match('/^[A-Za-z0-9_.:-]{1,120}$/D', $model)) finish(400, ['error' => 'Enter a model ID.']);
    $_SESSION['openai_key'] = $key;
    $_SESSION['model'] = $model;
    finish(200, ['configured' => true]);
}
if ($action === 'generate') {
    $key = $_SESSION['openai_key'] ?? '';
    if (!$key) finish(400, ['error' => 'Save your OpenAI API key in Configuration first.']);
    $instructions = trim($input['instructions'] ?? '');
    if (!$instructions) finish(400, ['error' => 'Enter a prompt.']);
    $request = ['model' => ($input['model'] ?? '') ?: $_SESSION['model'],
                'instructions' => $instructions."\nUse only the supplied context. Do not invent facts. Return plain text.",
                'input' => $input['input'] ?? '', 'max_output_tokens' => 500, 'store' => false];
    if (!empty($input['reasoning'])) $request['reasoning'] = ['effort' => $input['reasoning']];
    session_write_close();
    $curl = curl_init('https://api.openai.com/v1/responses');
    curl_setopt_array($curl, [CURLOPT_POST => true, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 90,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json','Authorization: Bearer '.$key],
        CURLOPT_POSTFIELDS => json_encode($request)]);
    $raw = curl_exec($curl);
    $status = curl_getinfo($curl, CURLINFO_RESPONSE_CODE);
    if ($raw === false || $status !== 200) finish(502, ['error' => "OpenAI request failed ($status). Check your key, model and quota in Configuration."]);
    $response = json_decode($raw, true);
    $parts = [];
    foreach ($response['output'] ?? [] as $item) {
        foreach ($item['content'] ?? [] as $part) {
            if (($part['type'] ?? '') === 'output_text') $parts[] = $part['text'];
        }
    }
    $text = trim(implode("\n", $parts));
    if (!$text) finish(502, ['error' => 'The model returned no message text.']);
    finish(200, ['text' => $text]);
}
if ($action !== 'data') finish(400, ['error' => 'Unknown operation.']);
$resource = $input['resource'] ?? '';
$method = $input['method'] ?? 'GET';
$reads = ['linkedin_profile_snapshots','vw_linkedin_persons_city_overview','vw_company_reminder_overview','linkedin_invitations','company','deal','vw_deals_overview','crm_reminders','prompt','notes_with_reminders_view','campaign','person_campaign'];
$writes = ['prompt','note','campaign','person_campaign','deal','rpc/create_note_with_optional_reminder','rpc/crm_contact_campaign_exclusion','rpc/crm_automatic_outreach','rpc/crm_person_journeys','rpc/crm_create_manual_person','rpc/crm_attach_person_profile'];
// Only accept single-record changes with the filters used by the extension.
parse_str($input['query'] ?? '', $filters);
$keys = ['prompt'=>['prompt_id'], 'company'=>['company_id'], 'deal'=>['deal_id'], 'note'=>['note_id'], 'campaign'=>['campaign_id'],
         'linkedin_invitations'=>['id','linkedin_url'], 'person_campaign'=>['person_id','campaign_id']];
$edits = $method === 'PATCH' && in_array($resource, ['prompt','company','deal','note','campaign','linkedin_invitations'], true);
$removals = $method === 'DELETE' && in_array($resource, ['note','person_campaign'], true);
$targeted = false;
if ($edits || $removals) {
    $matched = array_filter($keys[$resource], fn($key) => isset($filters[$key]) && is_string($filters[$key]) && preg_match('/^eq\..+$/D', $filters[$key]));
    $targeted = $resource === 'person_campaign' ? count($matched) === 2 : count($matched) > 0;
}
if (!($targeted || ($method === 'GET' && in_array($resource, $reads, true)) || ($method === 'POST' && in_array($resource, $writes, true)))) {
    finish(403, ['error' => 'Unsupported CRM operation.']);
}
$query = $input['query'] ?? '';
if (!is_string($query) || preg_match('/[\r\n#]/', $query)) finish(400, ['error' => 'Invalid query.']);
$prefer = $input['prefer'] ?? '';
if (!in_array($prefer, ['', 'count=exact', 'return=representation', 'return=minimal'], true)) finish(400, ['error' => 'Invalid preference.']);
$token = $_SESSION['token'];
session_write_close();
[$status, $raw, $headers] = upstream('/rest/v1/'.$resource.'?'.$query, $method, $input['body'] ?? null, $token, $prefer);
if (preg_match('/^content-range:\s*([^\r\n]+)/im', $headers, $match)) header('Content-Range: '.trim($match[1]));
http_response_code($status);
echo $raw;


<?php
/**
 * Plugin Name:       Samara ERP Tracking
 * Description:       Sends website form submissions, page views and WhatsApp-button taps to the Samara ERP, and keeps a browser copy of every form submit so a form Contact Form 7 refuses still reaches the ERP.
 * Version:           2026.12.22.1
 * Requires PHP:      7.4
 * Author:            Samara Yachting
 * License:           Proprietary
 *
 * Secrets stay in wp-config.php (above "That's all, stop editing!"):
 *   define('SAMARA_ERP_WEBHOOK_SECRET',  '<Website Form Webhook Secret>');
 *   define('SAMARA_ERP_PAGEVIEW_SECRET', '<Website Pageview Tracker Secret>');
 *
 * Same behaviour as the "Samara ERP" Code Snippet (docs/wordpress-cf7-webhook.php, 2026.12.09.2), as a
 * plugin. Everything lives in one class, so nothing clashes with that snippet's function names; while
 * the snippet (or a copy in functions.php / mu-plugins) is still active this plugin stands down and
 * says so in wp-admin, so page views and forms are never sent twice.
 */

if (!defined('ABSPATH')) exit; // only ever runs inside WordPress

final class Samara_ERP_Tracking {
    const VERSION    = '2026.12.22.1';
    const BASE       = 'https://erp.samarayachting.com/api/webhooks';
    const TENANT     = 'samara';
    const TOUCH_KEYS = array('utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid');
    // Same option + cron hook as the snippet, so sends it queued are retried here after the switch.
    const QUEUE      = 'samara_erp_cf7_queue';
    const RETRY_HOOK = 'samara_erp_cf7_retry';
    const BACKOFF    = array(60, 300, 900, 3600, 10800);

    private static $standing_down = false;

    // On init (priority 0): functions.php, mu-plugins and Code Snippets have all run by then.
    public static function boot() {
        if (self::legacy_snippet_active()) {
            self::$standing_down = true;
            add_action('admin_notices', array(__CLASS__, 'legacy_notice'));
            return;
        }
        add_action('wp_footer', array(__CLASS__, 'pageview_script'));
        add_action('wp_footer', array(__CLASS__, 'form_capture_script'), 20);
        add_action('rest_api_init', array(__CLASS__, 'register_routes'));
        add_action('wpcf7_before_send_mail', array(__CLASS__, 'forward_cf7'), 1);
        add_action('elementor_pro/forms/new_record', array(__CLASS__, 'forward_elementor'), 1, 2);
        add_filter('rest_post_dispatch', array(__CLASS__, 'relay_wa_tap'), 10, 3);
        add_action(self::RETRY_HOOK, array(__CLASS__, 'retry_queue'));
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET') || !defined('SAMARA_ERP_PAGEVIEW_SECRET')) {
            add_action('admin_notices', array(__CLASS__, 'secret_notice'));
        }
    }

    // The old snippet declares these globals; any one of them means it is still running somewhere.
    private static function legacy_snippet_active() {
        return defined('SAMARA_ERP_BASE') || function_exists('samara_erp_send') || function_exists('samara_erp_enrich')
            || function_exists('samara_erp_schedule_cf7_retry') || function_exists('samara_erp_visitor_ip');
    }

    // Where the old code lives (file:line), for the status page and the "paused" notice. It can sit in
    // a Snippets plugin (eval'd code), the theme, mu-plugins, wp-config.php or another plugin; the old
    // snippet's functions and its hook closures (REST /pv, footer tracker, CF7 send) point at it.
    private static function legacy_locations() {
        $found = array();
        $add = function ($file, $line) use (&$found) {
            if (!$file || $file === __FILE__) return;
            $found[$file . ($line ? ':' . $line : '')] = true;
        };
        foreach (array('samara_erp_send', 'samara_erp_enrich', 'samara_erp_schedule_cf7_retry', 'samara_erp_visitor_ip') as $fn) {
            if (!function_exists($fn)) continue;
            try { $r = new ReflectionFunction($fn); $add($r->getFileName(), $r->getStartLine()); } catch (Exception $e) {}
        }
        global $wp_filter;
        foreach (array('rest_api_init', 'wp_footer', 'wpcf7_mail_sent', 'wpcf7_before_send_mail', 'rest_post_dispatch') as $hook) {
            if (empty($wp_filter[$hook]) || !is_object($wp_filter[$hook])) continue;
            foreach ($wp_filter[$hook]->callbacks as $cbs) {
                foreach ($cbs as $cb) {
                    if (!($cb['function'] instanceof Closure)) continue;
                    try { $r = new ReflectionFunction($cb['function']); } catch (Exception $e) { continue; }
                    $file = $r->getFileName();
                    if (!$file || $file === __FILE__) continue;
                    // Only closures whose own lines mention the ERP (a file can hold other code too).
                    $src = @file($file);
                    if (!$src) { if (strpos($file, 'eval()') !== false) $add($file, $r->getStartLine()); continue; }
                    $body = implode('', array_slice($src, max(0, $r->getStartLine() - 1), max(1, $r->getEndLine() - $r->getStartLine() + 1)));
                    if (stripos($body, 'samara') !== false) $add($file, $r->getStartLine());
                }
            }
        }
        foreach (array(ABSPATH . 'wp-config.php', dirname(ABSPATH) . '/wp-config.php') as $cfg) {
            if (is_readable($cfg) && strpos((string) @file_get_contents($cfg), 'SAMARA_ERP_BASE') !== false) $add($cfg, 0);
        }
        return array_keys($found);
    }

    // ── 1. Browser: page-view beacon (to this site) + first-touch cookies — no secret here ──
    public static function pageview_script() {
        if (!defined('SAMARA_ERP_PAGEVIEW_SECRET')) return;
        ?>
        <script>
        (function () {
          var PAGEVIEW_ENDPOINT = <?php echo wp_json_encode(rest_url('samara/v1/pv')); ?>;
          var FT_KEYS = <?php echo wp_json_encode(self::TOUCH_KEYS); ?>;

          function getCookie(name) {
            var m = document.cookie.match(new RegExp('(^| )' + name + '=([^;]+)'));
            return m ? decodeURIComponent(m[2]) : '';
          }
          function setCookie(name, value, days) {
            var d = new Date();
            d.setTime(d.getTime() + days * 24 * 60 * 60 * 1000);
            document.cookie = name + '=' + encodeURIComponent(value) + ';expires=' + d.toUTCString() + ';path=/;SameSite=Lax';
          }
          function uuid() {
            return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) {
              var r = (Math.random() * 16) | 0, v = c === 'x' ? r : (r & 0x3) | 0x8;
              return v.toString(16);
            });
          }

          var visitorId = getCookie('samara_vid');
          if (!visitorId) {
            visitorId = uuid();
            setCookie('samara_vid', visitorId, 730);
          }

          var params = new URLSearchParams(window.location.search);
          // First touch: everything from the SAME first visit — its utm/click ids, landing page,
          // referrer and time — captured once, never overwritten.
          if (!getCookie('samara_ft_captured')) {
            FT_KEYS.forEach(function (key) {
              var val = params.get(key);
              if (val) setCookie('samara_ft_' + key, val, 90);
            });
            setCookie('samara_ft_landing_url', window.location.href.slice(0, 1500), 90);
            if (document.referrer) setCookie('samara_ft_referrer', document.referrer.slice(0, 1000), 90);
            setCookie('samara_ft_ts', new Date().toISOString(), 90);
            setCookie('samara_ft_captured', '1', 90);
          }

          var payload = {
            visitorId: visitorId,
            url: window.location.href,
            referrer: document.referrer || '',
            title: document.title || '',
            occurredAt: new Date().toISOString()
          };
          if (navigator.sendBeacon) {
            navigator.sendBeacon(PAGEVIEW_ENDPOINT, new Blob([JSON.stringify(payload)], { type: 'application/json' }));
          } else {
            fetch(PAGEVIEW_ENDPOINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true });
          }
        })();
        </script>
        <?php
    }

    public static function register_routes() {
        register_rest_route('samara/v1', '/pv', array(
            'methods'             => 'POST',
            'permission_callback' => '__return_true', // public beacon; the checks below + ERP rate limit guard it
            'callback'            => array(__CLASS__, 'route_pageview'),
        ));
        register_rest_route('samara/v1', '/form-capture', array(
            'methods'             => 'POST',
            'permission_callback' => '__return_true', // public beacon; checked below, the ERP rate-limits per IP
            'callback'            => array(__CLASS__, 'route_form_capture'),
        ));
    }

    private static function same_site($u) {
        $site_host = strtolower((string) wp_parse_url(home_url(), PHP_URL_HOST));
        $h = strtolower((string) wp_parse_url((string) $u, PHP_URL_HOST));
        return $h !== '' && ($h === $site_host || substr($h, -strlen('.' . $site_host)) === '.' . $site_host);
    }

    // ── 2. Server: forward each page view to the ERP ──
    public static function route_pageview(WP_REST_Request $request) {
        if (!defined('SAMARA_ERP_PAGEVIEW_SECRET')) return new WP_REST_Response(null, 204);

        $body       = $request->get_json_params();
        $visitor_id = isset($body['visitorId']) ? (string) $body['visitorId'] : '';
        $url        = isset($body['url']) ? (string) $body['url'] : '';

        // Only this site's own pages, sent from this site — drops other sites and junk before it
        // costs an ERP call. (Origin/Referer can be forged by a script; the ERP's per-visitor-IP rate
        // limit is what caps that.)
        $origin = $request->get_header('origin') ?: $request->get_header('referer');
        if (!preg_match('/^[A-Za-z0-9_-]{8,64}$/', $visitor_id)
            || strlen($url) > 2000 || !self::same_site($url)
            || ($origin && !self::same_site($origin))) {
            return new WP_REST_Response(null, 400);
        }

        wp_remote_post(self::BASE . '/pageview?tenant=' . self::TENANT, array(
            'timeout'  => 5,
            'blocking' => false, // don't hold the PHP worker on the ERP
            'headers'  => array(
                'Content-Type'     => 'application/json',
                'X-Webhook-Secret' => SAMARA_ERP_PAGEVIEW_SECRET,
            ),
            'body'     => wp_json_encode(array(
                'visitorId'  => $visitor_id,
                'url'        => $url,
                'referrer'   => isset($body['referrer']) ? substr((string) $body['referrer'], 0, 2000) : '',
                'title'      => isset($body['title']) ? substr(sanitize_text_field((string) $body['title']), 0, 300) : '',
                'occurredAt' => isset($body['occurredAt']) ? (string) $body['occurredAt'] : '',
                // Same source CF7 uses for its remote_ip.
                'visitor_ip' => isset($_SERVER['REMOTE_ADDR']) ? (string) $_SERVER['REMOTE_ADDR'] : '',
            )),
        ));
        return new WP_REST_Response(null, 204);
    }

    // ── 3. Server: forward each CF7 submission to the ERP ──
    // wpcf7_before_send_mail at priority 1 (after validation + spam check, before the mail and before
    // any other snippet), so a failing CF7 mail or another snippet that dies can't stop the lead. The
    // POST is blocking so a failure is seen; a failed send is queued and retried by WP-Cron. The ERP
    // drops a repeat of the same submission within 2 minutes, so a retry never stores a second copy.
    // A submit CF7 refuses never gets here — the browser copy (section 5) covers those.
    public static function forward_cf7($contact_form) {
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return;

        $submission = WPCF7_Submission::get_instance();
        if (!$submission) return;

        $data = array();
        foreach ($submission->get_posted_data() as $key => $value) {
            $data[$key] = is_array($value) ? implode(', ', $value) : (string) $value;
        }

        // CF7 form ID — the ERP ignores forms that are never a lead (newsletter 90693, handover §2).
        $data['form_id']   = (string) $contact_form->id();
        $data['form_kind'] = 'cf7';
        // Same id as the browser copy (section 5), so the ERP knows this submit did arrive.
        $data['samara_capture_id'] = self::capture_id_from_post();

        $data = self::enrich($data, (string) $submission->get_meta('url'), (string) $submission->get_meta('remote_ip'));
        self::send('cf7', wp_json_encode($data));
    }

    // ── 3b. Server: forward each Elementor Pro form submission to the ERP (phinisi.com) ──
    // Same webhook as CF7. Elementor field ids become the keys (name, email, phone, message, utm_* …);
    // any other question is added to the message as "Title: answer", and "<form name> – <first choice
    // field>" becomes the trip type.
    public static function forward_elementor($record, $handler) {
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return;

        $fields = (array) $record->get('fields');
        $form_name = (string) $record->get_form_settings('form_name');
        $data = array('form_id' => 'elementor:' . (string) $record->get_form_settings('id'), 'form_kind' => 'elementor', 'form_name' => $form_name);
        $extras = array();
        $choice = '';
        foreach ($fields as $id => $f) {
            $type  = isset($f['type']) ? (string) $f['type'] : '';
            if (in_array($type, array('honeypot', 'recaptcha', 'recaptcha_v3', 'acceptance', 'step', 'html', 'upload', 'password'), true)) continue;
            $value = isset($f['value']) ? (is_array($f['value']) ? implode(', ', $f['value']) : (string) $f['value']) : '';
            $data[(string) $id] = $value;
            if ($value === '' || self::known_field((string) $id)) continue;
            $title = isset($f['title']) && $f['title'] !== '' ? (string) $f['title'] : (string) $id;
            $extras[] = $title . ': ' . $value;
            if ($choice === '' && in_array($type, array('select', 'radio'), true)) $choice = $value;
        }
        if ($extras) $data['message'] = trim((isset($data['message']) ? $data['message'] : '') . "\n\n" . implode("\n", $extras));
        if (empty($data['trip-type'])) $data['trip-type'] = trim($form_name . ($choice !== '' ? ' – ' . $choice : ''));
        $data['samara_capture_id'] = self::capture_id_from_post();

        $page_url = isset($_POST['referrer']) ? esc_url_raw(wp_unslash($_POST['referrer'])) : (string) wp_get_referer();
        $data = self::enrich($data, $page_url, '');
        self::send('cf7', wp_json_encode($data));
    }

    // Keys the ERP reads by name — everything else on an Elementor form goes into the message.
    private static function known_field($key) {
        static $known = null;
        if ($known === null) {
            $known = array_merge(self::TOUCH_KEYS, array('name', 'first_name', 'last_name', 'email', 'phone', 'message', 'trip-type', 'trip_type',
                'check-in', 'check-out', 'guests', 'destination', 'duration', 'budget', 'ad_consent', 'consent_region', 'brand',
                'first_landing_page', 'first_referrer', 'last_landing_page', 'last_referrer', '_fbc', '_fbp', 'consent', 'samara_capture_id'));
        }
        return in_array(strtolower($key), $known, true) || strpos($key, 'ft_') === 0;
    }

    private static function capture_id_from_post() {
        $id = isset($_POST['samara_capture_id']) ? (string) wp_unslash($_POST['samara_capture_id']) : '';
        return preg_match('/^[A-Za-z0-9_-]{8,64}$/', $id) ? $id : '';
    }

    private static function cookie($name) {
        return isset($_COOKIE[$name]) ? sanitize_text_field(wp_unslash($_COOKIE[$name])) : '';
    }

    // Everything both copies (server hook and browser capture) add to a submission: page URL, visitor
    // IP + UA, visitor id, Meta cookies (unless consent says no), current + first touch, plugin version.
    private static function enrich($data, $page_url, $fallback_ip) {
        $data['page-url']   = $page_url;
        $data['visitor_ip'] = self::visitor_ip() ?: $fallback_ip;
        // The submit is the visitor's own browser request, so this is their User-Agent.
        $data['user_agent'] = isset($_SERVER['HTTP_USER_AGENT']) ? substr(sanitize_text_field(wp_unslash($_SERVER['HTTP_USER_AGENT'])), 0, 1000) : '';
        $data['samara_erp_plugin'] = self::VERSION;
        $data['visitorId'] = self::cookie('samara_vid');

        // Meta cookies, read server-side — unless the form already carries them. On a consent denial in
        // the EU/UK/CH or with no region, every spelling of them is removed instead (handover §2).
        if (self::meta_blocked($data)) {
            $data = self::strip_meta_cookies($data);
        } else {
            foreach (array('_fbp', '_fbc') as $meta_cookie) {
                if (empty($data[$meta_cookie]) || $data[$meta_cookie] === 'undefined') $data[$meta_cookie] = self::cookie($meta_cookie);
            }
        }

        // Current touch: this page's query string when it has the key; otherwise keep what the form's
        // own hidden field carries (filled from the URL or first-party cookies), so a click ID picked
        // up on an earlier page is not blanked here. First touch: the samara_ft_* cookie when set,
        // else the form's own ft_* field.
        $query = array();
        parse_str((string) wp_parse_url($page_url, PHP_URL_QUERY), $query);
        foreach (self::TOUCH_KEYS as $key) {
            if (isset($query[$key]) && trim((string) $query[$key]) !== '') {
                $data[$key] = sanitize_text_field($query[$key]);
            } elseif (!isset($data[$key]) || in_array(strtolower(trim($data[$key])), array('undefined', 'null'), true)) {
                $data[$key] = '';
            }
            $ft = self::cookie('samara_ft_' . $key);
            if ($ft !== '') $data['ft_' . $key] = $ft;
        }
        // The rest of the same first visit: landing page, referrer, time.
        foreach (array('landing_url', 'referrer', 'ts') as $ft_key) {
            $ft = self::cookie('samara_ft_' . $ft_key);
            if ($ft !== '') $data['ft_' . $ft_key] = $ft;
        }
        return $data;
    }

    // One blocking POST to an ERP webhook ('cf7' or 'form-capture'). True = the ERP answered 2xx (or
    // 4xx: a rejection — bad secret, no contact data — that a retry would not fix; the ERP logs those).
    private static function post($path, $body, $timeout) {
        $res = wp_remote_post(self::BASE . '/' . $path . '?tenant=' . self::TENANT, array(
            'timeout'  => $timeout,
            'blocking' => true,
            'headers'  => array(
                'Content-Type'     => 'application/json',
                'X-Webhook-Secret' => SAMARA_ERP_WEBHOOK_SECRET,
            ),
            'body'     => $body,
        ));
        if (is_wp_error($res)) {
            error_log('[samara-erp] ' . $path . ' forward failed: ' . $res->get_error_message());
            return false;
        }
        $code = (int) wp_remote_retrieve_response_code($res);
        if ($code >= 500 || $code === 0) {
            error_log('[samara-erp] ' . $path . ' forward failed: HTTP ' . $code);
            return false;
        }
        return true;
    }

    // Sends now; a failure waits in the retry queue.
    private static function send($path, $body) {
        if (!self::post($path, $body, 8)) self::queue($path, $body);
    }

    // Failed sends wait in an option (not autoloaded) and are retried by WP-Cron: 1, 5, 15, 60, 180
    // minutes, then dropped with an error_log line. The ERP matches a late copy to its browser capture
    // (same capture id), so a retry never stores a second enquiry.
    private static function queue($path, $body, $attempt = 0) {
        $queue = get_option(self::QUEUE, array());
        if (!is_array($queue)) $queue = array();
        $queue[] = array('path' => $path, 'body' => $body, 'attempt' => $attempt, 'due' => time() + self::BACKOFF[$attempt]);
        update_option(self::QUEUE, $queue, false);
        self::schedule_retry($queue);
    }

    private static function schedule_retry($queue) {
        if (!$queue || wp_next_scheduled(self::RETRY_HOOK)) return;
        wp_schedule_single_event(min(array_column($queue, 'due')), self::RETRY_HOOK);
    }

    public static function retry_queue() {
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return;
        $queue = get_option(self::QUEUE, array());
        if (!is_array($queue) || !$queue) return;
        update_option(self::QUEUE, array(), false); // taken; failures are re-queued below
        $left = array();
        foreach ($queue as $item) {
            $path = isset($item['path']) ? $item['path'] : 'cf7'; // items queued by 2026.12.04 have no path
            if ($item['due'] > time()) { $left[] = $item; continue; }
            if (self::post($path, $item['body'], 15)) continue;
            $next = $item['attempt'] + 1;
            if ($next >= count(self::BACKOFF)) {
                error_log('[samara-erp] ' . $path . ' forward dropped after ' . $next . ' tries: ' . substr($item['body'], 0, 500));
                continue;
            }
            $left[] = array('path' => $path, 'body' => $item['body'], 'attempt' => $next, 'due' => time() + self::BACKOFF[$next]);
        }
        // Merge with anything queued while this run was posting.
        $now = get_option(self::QUEUE, array());
        $all = array_merge(is_array($now) ? $now : array(), $left);
        update_option(self::QUEUE, $all, false);
        self::schedule_retry($all);
    }

    // True when Meta's cookies must not be read or sent: ad consent denied in the EU/UK/CH or with no
    // region (handover §2; same rule as the ERP's dropMetaCookies). Forms say ad_consent /
    // consent_region; WhatsApp taps may also say consent / region ($is_tap).
    private static function meta_blocked($data, $is_tap = false) {
        $pick = function ($keys) use ($data) {
            foreach ($keys as $k) if (isset($data[$k]) && trim((string) $data[$k]) !== '') return strtolower(trim((string) $data[$k]));
            return '';
        };
        $consent = $pick($is_tap ? array('ad_consent', 'consent') : array('ad_consent'));
        $region  = $pick($is_tap ? array('consent_region', 'region') : array('consent_region'));
        return $consent === 'denied' && in_array($region, array('', 'none', 'eu', 'eea', 'uk', 'ch'), true);
    }

    // Every spelling of _fbc / _fbp (_fbc, fbc, meta_fbc, ft_fbc …) removed — not fbclid.
    private static function strip_meta_cookies($data) {
        foreach (array_keys($data) as $k) {
            if (preg_match('/^(ft_)?_?(meta_)?fb[cp]$/i', (string) $k)) unset($data[$k]);
        }
        return $data;
    }

    // Visitor IP behind Cloudflare (CF-Connecting-IP), else REMOTE_ADDR.
    private static function visitor_ip() {
        foreach (array('HTTP_CF_CONNECTING_IP', 'REMOTE_ADDR') as $key) {
            if (!empty($_SERVER[$key])) {
                $ip = trim((string) $_SERVER[$key]);
                if (filter_var($ip, FILTER_VALIDATE_IP)) return $ip;
            }
        }
        return '';
    }

    // ── 4. Server: relay each WhatsApp-button tap to the ERP ──
    // Snippet 63 logs every tap on the WhatsApp button through this site's POST /wp-json/gb/v1/wa-tap.
    // After that endpoint succeeds, the same tap is forwarded to the ERP so it can match the WhatsApp
    // chat back to the click (ERP src/lib/wa-tap.ts). No change to snippet 63 needed.
    public static function relay_wa_tap($response, $server, $request) {
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return $response;
        if (!($request instanceof WP_REST_Request) || $request->get_route() !== '/gb/v1/wa-tap') return $response;
        if (is_wp_error($response) || $response->get_status() >= 300) return $response;

        $tap = $request->get_json_params();
        if (!is_array($tap) || !$tap) $tap = $request->get_body_params();
        if (!is_array($tap) || !$tap) return $response;
        // Values the tap endpoint itself may have added (e.g. the generated ref).
        $resp_data = $response->get_data();
        if (is_array($resp_data)) {
            foreach (array('ref', 'code', 'tapped_at', 'created_at') as $k) {
                if (empty($tap[$k]) && !empty($resp_data[$k])) $tap[$k] = $resp_data[$k];
            }
        }
        // Snippet 63 logs _fbc/_fbp with the tap; on a denial they must not leave the site (handover §2).
        if (self::meta_blocked($tap, true)) $tap = self::strip_meta_cookies($tap);
        $tap['ip'] = self::visitor_ip();
        $tap['ua'] = isset($_SERVER['HTTP_USER_AGENT']) ? substr(sanitize_text_field(wp_unslash($_SERVER['HTTP_USER_AGENT'])), 0, 1000) : '';
        if (empty($tap['tapped_at'])) $tap['tapped_at'] = gmdate('c');

        wp_remote_post(self::BASE . '/wa-tap?tenant=' . self::TENANT, array(
            'timeout'  => 5,
            'blocking' => false,
            'headers'  => array(
                'Content-Type'     => 'application/json',
                'X-Webhook-Secret' => SAMARA_ERP_WEBHOOK_SECRET,
            ),
            'body'     => wp_json_encode($tap),
        ));
        return $response;
    }

    // ── 5. Browser copy of every form submit → this site → ERP ──
    // Contact Form 7 checks a submit on the server (reCAPTCHA, spam, validation) and the hooks above only
    // run when it passes. Freshsales' own tracker reads the form in the browser instead, so forms CF7
    // refused (often an empty reCAPTCHA token in the Instagram / Facebook in-app browser) reached
    // Freshsales but never the ERP. Now the browser sends its own copy on submit, with a capture id it
    // also puts in the form; the server copy carries the same id. The ERP makes the lead from the
    // server copy as before, and from the browser copy only when the server copy never arrives (ERP
    // src/lib/form-capture.ts). Covers CF7 and Elementor Pro forms; any other form can opt in with
    // data-samara-capture on its <form>.
    public static function form_capture_script() {
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return;
        ?>
        <script id="samara-erp-form-capture">
        (function () {
          if (window.__samaraFormCapture) return; window.__samaraFormCapture = 1;
          var EP = <?php echo wp_json_encode(rest_url('samara/v1/form-capture')); ?>;
          var SKIP = /^(_wpcf7_.+|g-recaptcha-response|h-captcha-response|cf-turnstile-response|samara_capture_id|post_id|queried_id|referer_title|action|referrer)$/;
          function newId() {
            var a = new Uint8Array(16);
            (window.crypto || window.msCrypto).getRandomValues(a);
            return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
          }
          function send(o) {
            var b = JSON.stringify(o);
            try { if (navigator.sendBeacon && navigator.sendBeacon(EP, new Blob([b], { type: 'application/json' }))) return; } catch (e) {}
            try { fetch(EP, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: b, keepalive: true, credentials: 'same-origin' }); } catch (e) {}
          }
          function kindOf(f) {
            if (!f || f.tagName !== 'FORM') return '';
            if (f.classList.contains('wpcf7-form')) return 'cf7';
            if (f.classList.contains('elementor-form')) return 'elementor';
            return f.hasAttribute('data-samara-capture') ? 'other' : '';
          }
          function labelOf(f, el) {
            var l = el.id && f.querySelector('label[for="' + el.id + '"]');
            return l ? (l.textContent || '').trim().slice(0, 120) : '';
          }
          function collect(f) {
            var fields = {}, labels = {}, n = 0;
            for (var i = 0; i < f.elements.length && n < 100; i++) {
              var el = f.elements[i], name = el.name;
              if (!name || el.disabled) continue;
              var t = (el.type || '').toLowerCase();
              if (/^(file|password|submit|button|reset|image)$/.test(t)) continue;
              if ((t === 'checkbox' || t === 'radio') && !el.checked) continue;
              var key = name.replace(/^form_fields\[(.+)\]$/, '$1').replace(/\[\]$/, '');
              if (SKIP.test(key)) continue;
              var val = el.tagName === 'SELECT' && el.multiple
                ? Array.prototype.filter.call(el.options, function (o) { return o.selected; }).map(function (o) { return o.value; }).join(', ')
                : String(el.value == null ? '' : el.value);
              val = val.slice(0, 5000);
              fields[key] = fields[key] ? fields[key] + ', ' + val : val;
              var lab = labelOf(f, el); if (lab) labels[key] = lab;
              n++;
            }
            return { fields: fields, labels: labels };
          }
          // A CF7 form CF7's own script never set up (form.wpcf7 missing) — e.g. the copy Elementor shows
          // in a popup — is posted by the browser as a plain page reload: no reCAPTCHA token, no messages,
          // CF7 refuses it and the guest sees nothing. Set such forms up when a popup opens / a form is
          // added, and at the latest on submit.
          function cf7Ready(f) {
            if (f.wpcf7 || !window.wpcf7 || typeof window.wpcf7.init !== 'function') return !!f.wpcf7;
            try {
              window.wpcf7.init(f);
              var w = f.closest('.wpcf7');
              if (w) w.classList.replace('no-js', 'js');
            } catch (err) { return false; }
            return !!f.wpcf7;
          }
          function setupAll(root) {
            (root || document).querySelectorAll('.wpcf7 > form').forEach(function (f) {
              // Elementor's hidden popup templates are set up when shown, not before.
              if (f.closest('[data-elementor-type="popup"]') && !f.closest('.elementor-popup-modal')) return;
              cf7Ready(f);
            });
          }
          if (window.jQuery) window.jQuery(document).on('elementor/popup/show', function () { setTimeout(setupAll, 60); });
          document.addEventListener('elementor/popup/show', function () { setTimeout(setupAll, 60); });
          // Required fields the guest left empty (CF7 / Elementor / HTML required) — the ERP shows them
          // on a lead saved from an unfinished form.
          function missingOf(f) {
            var out = [], seen = {};
            for (var i = 0; i < f.elements.length; i++) {
              var el = f.elements[i], name = el.name;
              if (!name || el.disabled || seen[name]) continue;
              var t = (el.type || '').toLowerCase();
              if (/^(hidden|file|password|submit|button|reset|image)$/.test(t)) continue;
              var req = el.required || el.getAttribute('aria-required') === 'true' || /wpcf7-validates-as-required/.test(el.className || '');
              if (!req) continue;
              var empty;
              if (t === 'checkbox' || t === 'radio') empty = !f.querySelector('[name="' + name.replace(/"/g, '\\"') + '"]:checked');
              else empty = !String(el.value == null ? '' : el.value).trim();
              seen[name] = 1;
              if (empty) out.push(labelOf(f, el) || name.replace(/^form_fields\[(.+)\]$/, '$1'));
            }
            return out.slice(0, 30);
          }
          // One submit attempt = one capture id. The click on the submit button and the submit event
          // that follows it (or CF7's re-submit) are the same attempt; a new click later is a new one.
          function attempt(f, k, trigger) {
            try {
              var now = Date.now(), last = +(f.getAttribute('data-samara-capture-at') || 0);
              var id = f.getAttribute('data-samara-capture-id');
              if (!id || now - last > 3000) id = newId();
              f.setAttribute('data-samara-capture-id', id);
              f.setAttribute('data-samara-capture-at', String(now));
              var h = f.querySelector('input[name="samara_capture_id"]');
              if (!h) { h = document.createElement('input'); h.type = 'hidden'; h.name = 'samara_capture_id'; f.appendChild(h); }
              h.value = id;
              var c = collect(f);
              send({ kind: 'capture', capture_id: id, form_kind: k, trigger: trigger, page_url: location.href, fields: c.fields, labels: c.labels, missing: missingOf(f) });
            } catch (err) {}
          }
          // 2026.12.22.1 (Roy): the copy goes to the ERP FIRST — the moment the guest presses Submit,
          // before CF7, reCAPTCHA, the site's own checks or Freshworks run — so a form that then fails
          // (required field empty, reCAPTCHA stuck in the Instagram browser, a script that stops the
          // submit) still reaches the ERP. Listeners sit on window in the capture phase: the earliest
          // point a page script can see the click / submit.
          function submitterForm(el) {
            if (!el || !el.closest) return null;
            var b = el.closest('button, input[type="submit"], input[type="image"]');
            if (!b) return null;
            var t = (b.getAttribute('type') || (b.tagName === 'BUTTON' ? 'submit' : '')).toLowerCase();
            if (t !== 'submit' && t !== 'image') return null;
            return b.form || b.closest('form');
          }
          window.addEventListener('click', function (e) {
            var f = submitterForm(e.target), k = kindOf(f);
            if (k) attempt(f, k, 'click');
          }, true);
          window.addEventListener('submit', function (e) {
            var f = e.target, k = kindOf(f);
            if (!k) return;
            attempt(f, k, 'submit');
            if (k === 'cf7' && !f.wpcf7 && typeof f.requestSubmit === 'function' && cf7Ready(f)) {
              // CF7 is now listening: stop this plain post and submit again, so CF7 sends it (AJAX,
              // reCAPTCHA, messages) and the site's own checks (phone, dates) run on it as usual.
              e.preventDefault(); e.stopPropagation();
              setTimeout(function () { f.requestSubmit(); }, 0);
            }
          }, true);
          function formOf(e) {
            return e.target && (e.target.tagName === 'FORM' ? e.target : (e.target.querySelector && e.target.querySelector('form')));
          }
          function status(f, s) {
            var id = f && f.getAttribute && f.getAttribute('data-samara-capture-id');
            if (id && s) send({ kind: 'status', capture_id: id, status: String(s).slice(0, 40) });
          }
          // CF7 answers: mail_sent / validation_failed / spam / mail_failed / aborted …
          document.addEventListener('wpcf7submit', function (e) {
            var f = formOf(e);
            var d = e.detail || {};
            status(f, d.status || (d.apiResponse && d.apiResponse.status));
          }, false);
          // Elementor Pro answers (jQuery events on the form).
          if (window.jQuery) {
            window.jQuery(document).on('submit_success', '.elementor-form', function () { status(this, 'success'); });
            window.jQuery(document).on('error', '.elementor-form', function () { status(this, 'error'); });
          }
        })();
        </script>
        <?php
    }

    public static function route_form_capture(WP_REST_Request $request) {
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return new WP_REST_Response(null, 204);
        if (strlen((string) $request->get_body()) > 48000) return new WP_REST_Response(null, 413);

        $body = $request->get_json_params();
        if (!is_array($body)) return new WP_REST_Response(null, 400);
        $capture_id = isset($body['capture_id']) ? (string) $body['capture_id'] : '';
        if (!preg_match('/^[A-Za-z0-9_-]{8,64}$/', $capture_id)) return new WP_REST_Response(null, 400);

        $origin = $request->get_header('origin') ?: $request->get_header('referer');
        if ($origin && !self::same_site($origin)) return new WP_REST_Response(null, 400);

        if (isset($body['kind']) && $body['kind'] === 'status') {
            $status = isset($body['status']) ? substr(sanitize_key((string) $body['status']), 0, 40) : '';
            if ($status === '') return new WP_REST_Response(null, 400);
            self::send('form-capture', wp_json_encode(array('kind' => 'status', 'capture_id' => $capture_id, 'status' => $status)));
            return new WP_REST_Response(null, 204);
        }

        $page_url = isset($body['page_url']) ? (string) $body['page_url'] : '';
        if (strlen($page_url) > 2000 || !self::same_site($page_url)) return new WP_REST_Response(null, 400);
        $kind = isset($body['form_kind']) && in_array($body['form_kind'], array('cf7', 'elementor', 'other'), true) ? $body['form_kind'] : 'other';

        $data = array();
        $fields = isset($body['fields']) && is_array($body['fields']) ? array_slice($body['fields'], 0, 100, true) : array();
        foreach ($fields as $k => $v) {
            if (!is_scalar($v)) continue;
            $data[substr(preg_replace('/[^A-Za-z0-9_\-]/', '', (string) $k), 0, 80)] = substr(sanitize_textarea_field((string) $v), 0, 5000);
        }
        unset($data['']);
        // Same shape as the server copy: CF7 form id, Elementor extras folded into the message.
        if ($kind === 'cf7') {
            $data['form_id'] = isset($data['_wpcf7']) ? $data['_wpcf7'] : '';
        } elseif ($kind === 'elementor') {
            $data['form_id'] = 'elementor:' . (isset($data['form_id']) ? $data['form_id'] : '');
            $labels = isset($body['labels']) && is_array($body['labels']) ? $body['labels'] : array();
            $extras = array();
            foreach ($data as $k => $v) {
                if ($v === '' || $k === 'form_id' || $k === 'field_hp' || self::known_field($k)) continue;
                $title = isset($labels[$k]) && is_scalar($labels[$k]) ? sanitize_text_field((string) $labels[$k]) : $k;
                $extras[] = $title . ': ' . $v;
            }
            if ($extras) $data['message'] = trim((isset($data['message']) ? $data['message'] : '') . "\n\n" . implode("\n", $extras));
        }
        $data['form_kind'] = $kind;
        // Sent the moment Submit is pressed (2026.12.22.1): which required fields were still empty.
        if (isset($body['missing']) && is_array($body['missing'])) {
            $missing = array();
            foreach (array_slice($body['missing'], 0, 30) as $m) if (is_scalar($m) && ($m = substr(sanitize_text_field((string) $m), 0, 120)) !== '') $missing[] = $m;
            $data['samara_missing_fields'] = implode(', ', $missing);
        }
        if (isset($body['trigger']) && in_array($body['trigger'], array('click', 'submit'), true)) $data['samara_capture_trigger'] = $body['trigger'];
        $data = self::enrich($data, $page_url, '');

        self::send('form-capture', wp_json_encode(array(
            'kind'       => 'capture',
            'capture_id' => $capture_id,
            'form_kind'  => $kind,
            'fields'     => $data,
        )));
        return new WP_REST_Response(null, 204);
    }

    // ── wp-admin: notices + Tools › Samara ERP status page ──
    public static function legacy_notice() {
        if (!current_user_can('manage_options')) return;
        echo '<div class="notice notice-error"><p><strong>Samara ERP Tracking is paused.</strong> The old "Samara ERP" code is still active '
            . '(Snippets, the theme\'s functions.php or mu-plugins). Deactivate it — search Snippets for <code>samara_erp</code> — '
            . 'and this plugin takes over on the next page load. Until then the old code keeps running, so nothing is lost.</p>';
        $where = self::legacy_locations();
        if ($where) echo '<p>Old code found in: <code>' . implode('</code>, <code>', array_map('esc_html', $where)) . '</code></p>';
        echo '</div>';
    }

    public static function secret_notice() {
        if (!current_user_can('manage_options')) return;
        $missing = array();
        if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) $missing[] = 'SAMARA_ERP_WEBHOOK_SECRET (forms, WhatsApp taps)';
        if (!defined('SAMARA_ERP_PAGEVIEW_SECRET')) $missing[] = 'SAMARA_ERP_PAGEVIEW_SECRET (page views)';
        echo '<div class="notice notice-warning"><p><strong>Samara ERP Tracking:</strong> not set in wp-config.php: '
            . esc_html(implode(', ', $missing)) . '. That part sends nothing until it is set.</p></div>';
    }

    public static function admin_menu() {
        add_management_page('Samara ERP', 'Samara ERP', 'manage_options', 'samara-erp-tracking', array(__CLASS__, 'status_page'));
    }

    public static function status_page() {
        if (!current_user_can('manage_options')) return;
        $queue = get_option(self::QUEUE, array());
        $next  = wp_next_scheduled(self::RETRY_HOOK);
        $rows  = array(
            'Plugin version'                     => self::VERSION,
            'Status'                             => self::$standing_down ? 'Paused — the old snippet is still active' : 'Active',
            'Old code found in'                  => self::$standing_down ? (implode(' , ', self::legacy_locations()) ?: 'not located — search all files for SAMARA_ERP_BASE') : '—',
            'Form webhook secret (wp-config)'    => defined('SAMARA_ERP_WEBHOOK_SECRET') ? 'Set' : 'Missing',
            'Page-view secret (wp-config)'       => defined('SAMARA_ERP_PAGEVIEW_SECRET') ? 'Set' : 'Missing',
            'Contact Form 7'                     => class_exists('WPCF7_Submission') ? 'Found' : 'Not installed',
            'Sends waiting for retry'            => is_array($queue) ? (string) count($queue) : '0',
            'Next retry'                         => $next ? get_date_from_gmt(gmdate('Y-m-d H:i:s', $next), 'Y-m-d H:i:s') : '—',
            'ERP'                                => self::BASE . ' (tenant ' . self::TENANT . ')',
        );
        echo '<div class="wrap"><h1>Samara ERP Tracking</h1><table class="widefat striped" style="max-width:720px"><tbody>';
        foreach ($rows as $k => $v) echo '<tr><th style="width:280px">' . esc_html($k) . '</th><td>' . esc_html($v) . '</td></tr>';
        echo '</tbody></table></div>';
    }
}

add_action('init', array('Samara_ERP_Tracking', 'boot'), 0);
add_action('admin_menu', array('Samara_ERP_Tracking', 'admin_menu'));

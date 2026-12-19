<?php
// LEGACY (Code Snippets version). Superseded on 19 Dec 2026 by the plugin
// docs/wordpress-plugin/samara-erp-tracking/ (zip: docs/wordpress-plugin/samara-erp-tracking.zip) —
// same behaviour; change the plugin, not this file.

if (!defined('ABSPATH')) exit; // only ever runs inside WordPress

const SAMARA_ERP_BASE   = 'https://erp.samarayachting.com/api/webhooks';
const SAMARA_ERP_TENANT = 'samara';
const SAMARA_TOUCH_KEYS = array('utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid');
const SAMARA_ERP_VERSION = '2026.12.09.2';

// ── 1. Browser: page-view beacon (to this site) + first-touch cookies — no secret here ──
add_action('wp_footer', function () {
    if (!defined('SAMARA_ERP_PAGEVIEW_SECRET')) return;
    ?>
    <script>
    (function () {
      var PAGEVIEW_ENDPOINT = <?php echo wp_json_encode(rest_url('samara/v1/pv')); ?>;
      var FT_KEYS = <?php echo wp_json_encode(SAMARA_TOUCH_KEYS); ?>;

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
      // First touch (marketing audit 2026-11-24): everything from the SAME first visit — its
      // utm/click ids, landing page, referrer and time — captured once, never overwritten.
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

      var beaconUrl = PAGEVIEW_ENDPOINT;
      var payload = {
        visitorId: visitorId,
        url: window.location.href,
        referrer: document.referrer || '',
        title: document.title || '',
        occurredAt: new Date().toISOString()
      };
      if (navigator.sendBeacon) {
        navigator.sendBeacon(beaconUrl, new Blob([JSON.stringify(payload)], { type: 'application/json' }));
      } else {
        fetch(beaconUrl, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload), keepalive: true });
      }
    })();
    </script>
    <?php
});

// ── 2. Server: forward each page view to the ERP ──
add_action('rest_api_init', function () {
    register_rest_route('samara/v1', '/pv', array(
        'methods'             => 'POST',
        'permission_callback' => '__return_true', // public beacon; the checks below + ERP rate limit guard it
        'callback'            => function (WP_REST_Request $request) {
            if (!defined('SAMARA_ERP_PAGEVIEW_SECRET')) return new WP_REST_Response(null, 204);

            $body       = $request->get_json_params();
            $visitor_id = isset($body['visitorId']) ? (string) $body['visitorId'] : '';
            $url        = isset($body['url']) ? (string) $body['url'] : '';
            $site_host  = strtolower((string) wp_parse_url(home_url(), PHP_URL_HOST));

            // Only this site's own pages, sent from this site — drops other sites and junk
            // before it costs an ERP call. (Origin/Referer can be forged by a script; the
            // ERP's per-visitor-IP rate limit is what caps that.)
            $same_site = function ($u) use ($site_host) {
                $h = strtolower((string) wp_parse_url((string) $u, PHP_URL_HOST));
                return $h !== '' && ($h === $site_host || substr($h, -strlen('.' . $site_host)) === '.' . $site_host);
            };
            $origin = $request->get_header('origin') ?: $request->get_header('referer');
            if (!preg_match('/^[A-Za-z0-9_-]{8,64}$/', $visitor_id)
                || strlen($url) > 2000 || !$same_site($url)
                || ($origin && !$same_site($origin))) {
                return new WP_REST_Response(null, 400);
            }

            wp_remote_post(SAMARA_ERP_BASE . '/pageview?tenant=' . SAMARA_ERP_TENANT, array(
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
        },
    ));
});

// ── 3. Server: forward each CF7 submission to the ERP ──
// Runs on wpcf7_before_send_mail at priority 1 (after validation + spam check, before the mail and
// before any other snippet such as the Freshsales deal maker), so a failing CF7 mail, or another
// snippet that dies / times out, can no longer stop the lead from reaching the ERP. The POST is
// blocking so a failure is seen; a failed send is queued and retried by WP-Cron (see below). The ERP
// drops a repeat of the same submission within 2 minutes, so a retry never stores a second copy.
// A submit CF7 refuses never gets here — the browser copy (section 5) covers those.
// (Before 2026-12-04 this was wpcf7_mail_sent + blocking=false: ~60% of Mischief landing-page
// leads never arrived, with no error anywhere.)
add_action('wpcf7_before_send_mail', function ($contact_form) {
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
    $data['samara_capture_id'] = samara_erp_capture_id_from_post();

    $data = samara_erp_enrich($data, (string) $submission->get_meta('url'), (string) $submission->get_meta('remote_ip'));
    samara_erp_send('cf7', wp_json_encode($data));
}, 1);

// ── 3b. Server: forward each Elementor Pro form submission to the ERP (phinisi.com) ──
// Same webhook as CF7. Elementor field ids become the keys (name, email, phone, message, utm_* …);
// any other question ("I'm interested in", "Country", "Timeline" …) is added to the message as
// "Title: answer", and "<form name> – <first choice field>" becomes the trip type.
add_action('elementor_pro/forms/new_record', function ($record, $handler) {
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
        if ($value === '' || samara_erp_known_field((string) $id)) continue;
        $title = isset($f['title']) && $f['title'] !== '' ? (string) $f['title'] : (string) $id;
        $extras[] = $title . ': ' . $value;
        if ($choice === '' && in_array($type, array('select', 'radio'), true)) $choice = $value;
    }
    if ($extras) $data['message'] = trim((isset($data['message']) ? $data['message'] : '') . "\n\n" . implode("\n", $extras));
    if (empty($data['trip-type'])) $data['trip-type'] = trim($form_name . ($choice !== '' ? ' – ' . $choice : ''));
    $data['samara_capture_id'] = samara_erp_capture_id_from_post();

    $page_url = isset($_POST['referrer']) ? esc_url_raw(wp_unslash($_POST['referrer'])) : (string) wp_get_referer();
    $data = samara_erp_enrich($data, $page_url, '');
    samara_erp_send('cf7', wp_json_encode($data));
}, 1, 2);

// Keys the ERP reads by name — everything else on an Elementor form goes into the message.
function samara_erp_known_field($key) {
    static $known = null;
    if ($known === null) {
        $known = array_merge(SAMARA_TOUCH_KEYS, array('name', 'first_name', 'last_name', 'email', 'phone', 'message', 'trip-type', 'trip_type',
            'check-in', 'check-out', 'guests', 'destination', 'duration', 'budget', 'ad_consent', 'consent_region', 'brand',
            'first_landing_page', 'first_referrer', 'last_landing_page', 'last_referrer', '_fbc', '_fbp', 'consent', 'samara_capture_id'));
    }
    return in_array(strtolower($key), $known, true) || strpos($key, 'ft_') === 0;
}

function samara_erp_capture_id_from_post() {
    $id = isset($_POST['samara_capture_id']) ? (string) wp_unslash($_POST['samara_capture_id']) : '';
    return preg_match('/^[A-Za-z0-9_-]{8,64}$/', $id) ? $id : '';
}

// Everything both copies (server hook and browser capture) add to a submission: page URL, visitor
// IP + UA, visitor id, Meta cookies (unless consent says no), current + first touch, plugin version.
function samara_erp_enrich($data, $page_url, $fallback_ip) {
    $data['page-url']   = $page_url;
    $data['visitor_ip'] = samara_erp_visitor_ip() ?: $fallback_ip;
    // The submit is the visitor's own browser request, so this is their User-Agent.
    $data['user_agent'] = isset($_SERVER['HTTP_USER_AGENT']) ? substr(sanitize_text_field(wp_unslash($_SERVER['HTTP_USER_AGENT'])), 0, 1000) : '';
    $data['samara_erp_plugin'] = SAMARA_ERP_VERSION;

    $cookie = function ($name) {
        return isset($_COOKIE[$name]) ? sanitize_text_field(wp_unslash($_COOKIE[$name])) : '';
    };
    $data['visitorId'] = $cookie('samara_vid');

    // Meta cookies, read server-side like the old deal maker did (snippet 92) — unless the form
    // already carries them. On a consent denial in the EU/UK/CH or with no region, every spelling
    // of them is removed instead (handover §2).
    if (samara_erp_meta_blocked($data)) {
        $data = samara_erp_strip_meta_cookies($data);
    } else {
        foreach (array('_fbp', '_fbc') as $meta_cookie) {
            if (empty($data[$meta_cookie]) || $data[$meta_cookie] === 'undefined') $data[$meta_cookie] = $cookie($meta_cookie);
        }
    }

    // Current touch: this page's query string when it has the key; otherwise keep what the form's
    // own hidden field carries — snippet 62 fills it from the URL OR its first-party cookies
    // (handover §2), so a click ID picked up on an earlier page must not be blanked here.
    // First touch: the samara_ft_* cookie when set, else the form's own ft_* field.
    $query = array();
    parse_str((string) wp_parse_url($page_url, PHP_URL_QUERY), $query);
    foreach (SAMARA_TOUCH_KEYS as $key) {
        if (isset($query[$key]) && trim((string) $query[$key]) !== '') {
            $data[$key] = sanitize_text_field($query[$key]);
        } elseif (!isset($data[$key]) || in_array(strtolower(trim($data[$key])), array('undefined', 'null'), true)) {
            $data[$key] = '';
        }
        $ft = $cookie('samara_ft_' . $key);
        if ($ft !== '') $data['ft_' . $key] = $ft;
    }
    // The rest of the same first visit: landing page, referrer, time (ERP: Inquiry.firstLandingUrl /
    // firstReferrer / firstTouchAt). A visitor captured before 2026.11.24.1 has no samara_ft_ts — the
    // ERP then falls back to this visit for the whole first touch.
    foreach (array('landing_url', 'referrer', 'ts') as $ft_key) {
        $ft = $cookie('samara_ft_' . $ft_key);
        if ($ft !== '') $data['ft_' . $ft_key] = $ft;
    }
    return $data;
}

// One blocking POST to an ERP webhook ('cf7' or 'form-capture'). True = the ERP answered 2xx (or
// 4xx: a rejection — bad secret, no contact data — that a retry would not fix; the ERP logs those).
function samara_erp_post($path, $body, $timeout) {
    $res = wp_remote_post(SAMARA_ERP_BASE . '/' . $path . '?tenant=' . SAMARA_ERP_TENANT, array(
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
function samara_erp_send($path, $body) {
    if (!samara_erp_post($path, $body, 8)) samara_erp_queue($path, $body);
}

// Failed sends wait in an option (not autoloaded) and are retried by WP-Cron: 1, 5, 15, 60, 180
// minutes, then dropped with an error_log line. The ERP matches a late copy to its browser capture
// (same capture id), so a retry never stores a second enquiry.
const SAMARA_ERP_CF7_QUEUE   = 'samara_erp_cf7_queue';
const SAMARA_ERP_CF7_BACKOFF = array(60, 300, 900, 3600, 10800);

function samara_erp_queue($path, $body, $attempt = 0) {
    $queue = get_option(SAMARA_ERP_CF7_QUEUE, array());
    if (!is_array($queue)) $queue = array();
    $queue[] = array('path' => $path, 'body' => $body, 'attempt' => $attempt, 'due' => time() + SAMARA_ERP_CF7_BACKOFF[$attempt]);
    update_option(SAMARA_ERP_CF7_QUEUE, $queue, false);
    samara_erp_schedule_cf7_retry($queue);
}

function samara_erp_schedule_cf7_retry($queue) {
    if (!$queue || wp_next_scheduled('samara_erp_cf7_retry')) return;
    wp_schedule_single_event(min(array_column($queue, 'due')), 'samara_erp_cf7_retry');
}

add_action('samara_erp_cf7_retry', function () {
    if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return;
    $queue = get_option(SAMARA_ERP_CF7_QUEUE, array());
    if (!is_array($queue) || !$queue) return;
    update_option(SAMARA_ERP_CF7_QUEUE, array(), false); // taken; failures are re-queued below
    $left = array();
    foreach ($queue as $item) {
        $path = isset($item['path']) ? $item['path'] : 'cf7'; // items queued by 2026.12.04 have no path
        if ($item['due'] > time()) { $left[] = $item; continue; }
        if (samara_erp_post($path, $item['body'], 15)) continue;
        $next = $item['attempt'] + 1;
        if ($next >= count(SAMARA_ERP_CF7_BACKOFF)) {
            error_log('[samara-erp] ' . $path . ' forward dropped after ' . $next . ' tries: ' . substr($item['body'], 0, 500));
            continue;
        }
        $left[] = array('path' => $path, 'body' => $item['body'], 'attempt' => $next, 'due' => time() + SAMARA_ERP_CF7_BACKOFF[$next]);
    }
    // Merge with anything queued while this run was posting.
    $now = get_option(SAMARA_ERP_CF7_QUEUE, array());
    $all = array_merge(is_array($now) ? $now : array(), $left);
    update_option(SAMARA_ERP_CF7_QUEUE, $all, false);
    samara_erp_schedule_cf7_retry($all);
});

// True when Meta's cookies must not be read or sent: ad consent denied in the EU/UK/CH or with no
// region (handover §2; same rule as the ERP's dropMetaCookies). Forms say ad_consent /
// consent_region; snippet 63 taps may also say consent / region ($is_tap).
function samara_erp_meta_blocked($data, $is_tap = false) {
    $pick = function ($keys) use ($data) {
        foreach ($keys as $k) if (isset($data[$k]) && trim((string) $data[$k]) !== '') return strtolower(trim((string) $data[$k]));
        return '';
    };
    $consent = $pick($is_tap ? array('ad_consent', 'consent') : array('ad_consent'));
    $region  = $pick($is_tap ? array('consent_region', 'region') : array('consent_region'));
    return $consent === 'denied' && in_array($region, array('', 'none', 'eu', 'eea', 'uk', 'ch'), true);
}

// Every spelling of _fbc / _fbp (_fbc, fbc, meta_fbc, ft_fbc …) removed — not fbclid.
function samara_erp_strip_meta_cookies($data) {
    foreach (array_keys($data) as $k) {
        if (preg_match('/^(ft_)?_?(meta_)?fb[cp]$/i', (string) $k)) unset($data[$k]);
    }
    return $data;
}

// Visitor IP behind Cloudflare (CF-Connecting-IP), else REMOTE_ADDR — same as the old deal maker.
function samara_erp_visitor_ip() {
    foreach (array('HTTP_CF_CONNECTING_IP', 'REMOTE_ADDR') as $key) {
        if (!empty($_SERVER[$key])) {
            $ip = trim((string) $_SERVER[$key]);
            if (filter_var($ip, FILTER_VALIDATE_IP)) return $ip;
        }
    }
    return '';
}

// ── 4. Server: relay each WhatsApp-button tap to the ERP ──
// Snippet 63 logs every tap on the WhatsApp button (ref "SL-XXXXX", click IDs, UTMs, consent…)
// through this site's POST /wp-json/gb/v1/wa-tap. After that endpoint succeeds, the same tap is
// forwarded to the ERP so it can match the WhatsApp chat back to the click (ERP src/lib/wa-tap.ts).
// No change to snippet 63 needed.
add_filter('rest_post_dispatch', function ($response, $server, $request) {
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
    if (samara_erp_meta_blocked($tap, true)) $tap = samara_erp_strip_meta_cookies($tap);
    $tap['ip'] = samara_erp_visitor_ip();
    $tap['ua'] = isset($_SERVER['HTTP_USER_AGENT']) ? substr(sanitize_text_field(wp_unslash($_SERVER['HTTP_USER_AGENT'])), 0, 1000) : '';
    if (empty($tap['tapped_at'])) $tap['tapped_at'] = gmdate('c');

    wp_remote_post(SAMARA_ERP_BASE . '/wa-tap?tenant=' . SAMARA_ERP_TENANT, array(
        'timeout'  => 5,
        'blocking' => false,
        'headers'  => array(
            'Content-Type'     => 'application/json',
            'X-Webhook-Secret' => SAMARA_ERP_WEBHOOK_SECRET,
        ),
        'body'     => wp_json_encode($tap),
    ));
    return $response;
}, 10, 3);

// ── 5. Browser copy of every form submit → this site → ERP (2026.12.09) ──
// Contact Form 7 checks a submit on the server (reCAPTCHA, spam, validation) and the hooks above only
// run when it passes. Freshsales' own tracker reads the form in the browser instead, so forms CF7
// refused (often an empty reCAPTCHA token in the Instagram / Facebook in-app browser) reached
// Freshsales but never the ERP — ~40% of the Mischief landing-page leads in Dec 2026. Now the
// browser sends its own copy on submit, with a capture id it also puts in the form; the server copy
// carries the same id. The ERP makes the lead from the server copy as before, and from the browser
// copy only when the server copy never arrives (ERP src/lib/form-capture.ts). Covers CF7 and
// Elementor Pro forms; any other form can opt in with data-samara-capture on its <form>.
add_action('wp_footer', function () {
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
      // in a popup (Otium "otium-lm-card" 5514, Dec 2026) — is posted by the browser as a plain page
      // reload: no reCAPTCHA token, no messages, CF7 refuses it and the guest sees nothing. Set such
      // forms up when a popup opens / a form is added, and at the latest on submit.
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
      // Capture phase on document: runs before CF7 / Elementor read the form, so the hidden capture
      // id is part of what they post.
      document.addEventListener('submit', function (e) {
        var f = e.target, k = kindOf(f);
        if (!k) return;
        if (k === 'cf7' && !f.wpcf7 && typeof f.requestSubmit === 'function' && cf7Ready(f)) {
          // CF7 is now listening: stop this plain post and submit again, so CF7 sends it (AJAX,
          // reCAPTCHA, messages) and the site's own checks (phone, dates) run on it as usual.
          e.preventDefault(); e.stopPropagation();
          setTimeout(function () { f.requestSubmit(); }, 0);
          return;
        }
        try {
          var id = newId();
          f.setAttribute('data-samara-capture-id', id);
          var h = f.querySelector('input[name="samara_capture_id"]');
          if (!h) { h = document.createElement('input'); h.type = 'hidden'; h.name = 'samara_capture_id'; f.appendChild(h); }
          h.value = id;
          // A CF7 form CF7's script runs: the copy goes out when CF7 really sends the form
          // (wpcf7beforesubmit below), not here — this listener runs before the site's own checks
          // (the Otium card's phone / name check), and a submit they stop never reaches CF7, so its
          // copy would come back as a "rescued" lead of half-typed fields (2026.12.09.2).
          if (k === 'cf7' && f.wpcf7) { f.setAttribute('data-samara-capture-pending', '1'); return; }
          f.removeAttribute('data-samara-capture-pending');
          var c = collect(f);
          send({ kind: 'capture', capture_id: id, form_kind: k, page_url: location.href, fields: c.fields, labels: c.labels });
        } catch (err) {}
      }, true);
      function formOf(e) {
        return e.target && (e.target.tagName === 'FORM' ? e.target : (e.target.querySelector && e.target.querySelector('form')));
      }
      // The capture of a CF7 submit, sent once CF7 sends the form (at the latest with its answer).
      function flushCapture(f) {
        if (!f || !f.getAttribute || f.getAttribute('data-samara-capture-pending') !== '1') return;
        f.removeAttribute('data-samara-capture-pending');
        try {
          var c = collect(f);
          send({ kind: 'capture', capture_id: f.getAttribute('data-samara-capture-id'), form_kind: 'cf7', page_url: location.href, fields: c.fields, labels: c.labels });
        } catch (err) {}
      }
      document.addEventListener('wpcf7beforesubmit', function (e) { flushCapture(formOf(e)); }, false);
      function status(f, s) {
        var id = f && f.getAttribute && f.getAttribute('data-samara-capture-id');
        if (id && s) send({ kind: 'status', capture_id: id, status: String(s).slice(0, 40) });
      }
      // CF7 answers: mail_sent / validation_failed / spam / mail_failed / aborted …
      document.addEventListener('wpcf7submit', function (e) {
        var f = formOf(e);
        var d = e.detail || {};
        flushCapture(f);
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
}, 20);

add_action('rest_api_init', function () {
    register_rest_route('samara/v1', '/form-capture', array(
        'methods'             => 'POST',
        'permission_callback' => '__return_true', // public beacon; checked below, the ERP rate-limits per IP
        'callback'            => function (WP_REST_Request $request) {
            if (!defined('SAMARA_ERP_WEBHOOK_SECRET')) return new WP_REST_Response(null, 204);
            if (strlen((string) $request->get_body()) > 48000) return new WP_REST_Response(null, 413);

            $body = $request->get_json_params();
            if (!is_array($body)) return new WP_REST_Response(null, 400);
            $capture_id = isset($body['capture_id']) ? (string) $body['capture_id'] : '';
            if (!preg_match('/^[A-Za-z0-9_-]{8,64}$/', $capture_id)) return new WP_REST_Response(null, 400);

            $site_host = strtolower((string) wp_parse_url(home_url(), PHP_URL_HOST));
            $same_site = function ($u) use ($site_host) {
                $h = strtolower((string) wp_parse_url((string) $u, PHP_URL_HOST));
                return $h !== '' && ($h === $site_host || substr($h, -strlen('.' . $site_host)) === '.' . $site_host);
            };
            $origin = $request->get_header('origin') ?: $request->get_header('referer');
            if ($origin && !$same_site($origin)) return new WP_REST_Response(null, 400);

            if (isset($body['kind']) && $body['kind'] === 'status') {
                $status = isset($body['status']) ? substr(sanitize_key((string) $body['status']), 0, 40) : '';
                if ($status === '') return new WP_REST_Response(null, 400);
                samara_erp_send('form-capture', wp_json_encode(array('kind' => 'status', 'capture_id' => $capture_id, 'status' => $status)));
                return new WP_REST_Response(null, 204);
            }

            $page_url = isset($body['page_url']) ? (string) $body['page_url'] : '';
            if (strlen($page_url) > 2000 || !$same_site($page_url)) return new WP_REST_Response(null, 400);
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
                    if ($v === '' || $k === 'form_id' || $k === 'field_hp' || samara_erp_known_field($k)) continue;
                    $title = isset($labels[$k]) && is_scalar($labels[$k]) ? sanitize_text_field((string) $labels[$k]) : $k;
                    $extras[] = $title . ': ' . $v;
                }
                if ($extras) $data['message'] = trim((isset($data['message']) ? $data['message'] : '') . "\n\n" . implode("\n", $extras));
            }
            $data['form_kind'] = $kind;
            $data = samara_erp_enrich($data, $page_url, '');

            samara_erp_send('form-capture', wp_json_encode(array(
                'kind'       => 'capture',
                'capture_id' => $capture_id,
                'form_kind'  => $kind,
                'fields'     => $data,
            )));
            return new WP_REST_Response(null, 204);
        },
    ));
});

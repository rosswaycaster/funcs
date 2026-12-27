from pathlib import Path
from playwright.sync_api import sync_playwright
import os
import re
import struct
import subprocess
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

FORBIDDEN_TERMS = [
    'Milestone 114',
    'Frozen Blinds',
    'BLIND_113',
    'BLIND_TRIO_B',
    'PREVIEW_BLIND',
    'Neg DFP',
    'R2A',
    'Eq. 8.2.2',
    'Equation 8.2.2',
    'FMEM',
    'PLTC',
    'FNC2',
    'Plato',
    'Trio',
    'funcs.ai',
    'FuncsSemantic74',
    'compiler104',
    '57.85',
    'preview.async',
    'compilePreview',
    'TaskSpec Compiler',
    '[ preview ]',
    '[ compiler ]',
    'models.funcs.com',
    'Cloudflare R2',
]
FORBIDDEN_RE = re.compile(r'\bmilestone\s+\d+\b', re.IGNORECASE)

VIEWPORTS = [(1280, 900), (390, 844), (320, 700)]
ROUTES = ['/', '/playground', '/docs']


def http_get(base_url: str, path: str) -> tuple[int, str, bytes]:
    req = urllib.request.Request(base_url.rstrip('/') + path, method='GET')
    with urllib.request.urlopen(req, timeout=10) as resp:
        ctype = (resp.headers.get('Content-Type') or '').split(';')[0].strip().lower()
        return resp.status, ctype, resp.read()


def assert_http_blocked(base_url: str, path: str):
    req = urllib.request.Request(base_url.rstrip('/') + path, method='GET')
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            raise AssertionError(f'Expected 403/404 for {path}, got {resp.status}')
    except urllib.error.HTTPError as err:
        assert err.code in (403, 404), f'Expected 403/404 for {path}, got {err.code}'


def assert_http_ok(base_url: str, path: str, expected_mime: str | None = None) -> bytes:
    status, ctype, data = http_get(base_url, path)
    assert status == 200, f'Expected 200 for {path}, got {status}'
    if expected_mime is not None:
        assert ctype == expected_mime, (
            f'Expected Content-Type {expected_mime!r} for {path}, got {ctype!r}'
        )
    return data


def check_forbidden_terms(text: str, context: str):
    lower = text.lower()
    for term in FORBIDDEN_TERMS:
        assert term.lower() not in lower, f'Forbidden term {term!r} found in {context}'
    m = FORBIDDEN_RE.search(text)
    assert not m, f'Forbidden milestone string {m.group(0)!r} found in {context}'


def verify_png_dimensions(data: bytes, expected_w: int, expected_h: int, context: str):
    assert data[:8] == b'\x89PNG\r\n\x1a\n', f'{context} is not a valid PNG'
    assert data[12:16] == b'IHDR', f'{context} missing IHDR chunk'
    w, h = struct.unpack('>II', data[16:24])
    assert (w, h) == (expected_w, expected_h), (
        f'{context} expected {expected_w}x{expected_h}, got {w}x{h}'
    )


def verify_http_security_and_assets(base_url: str):
    for blocked in [
        '/package.json',
        '/site/../package.json',
        '/funcs/../package.json',
        '/cartridges/../package.json',
        '/wasm/build.sh',
    ]:
        assert_http_blocked(base_url, blocked)

    for cart_file in [
        '/cartridges/booking.func',
        '/cartridges/invoice.func',
        '/cartridges/support.func',
        '/cartridges/editor.func',
        '/cartridges/commerce.func',
    ]:
        assert_http_ok(base_url, cart_file, expected_mime='application/octet-stream')

    for html_route in [
        '/',
        '/playground',
        '/docs',
        '/site/index.html',
        '/site/playground.html',
        '/site/docs.html',
    ]:
        assert_http_ok(base_url, html_route, expected_mime='text/html')

    mime_checks = [
        ('/site/brand/logo/funcs-logo.svg', 'image/svg+xml'),
        ('/site/brand/logo/funcs-logo-on-dark.svg', 'image/svg+xml'),
        ('/site/brand/icon/favicon.svg', 'image/svg+xml'),
        ('/site/brand/mark/funcs-mark.svg', 'image/svg+xml'),
        ('/site/brand/kit-sheet.png', 'image/png'),
        ('/site/brand/logo/funcs-logo@2x.png', 'image/png'),
        ('/site/brand/og-image.png', 'image/png'),
        ('/site/brand/fonts/GoogleSansFlex-Latin.ttf', 'font/ttf'),
    ]
    for path, mime in mime_checks:
        data = assert_http_ok(base_url, path, expected_mime=mime)
        if path == '/site/brand/og-image.png':
            verify_png_dimensions(data, 1200, 630, path)

    for asset_path in [
        '/models.manifest.json',
        '/assets/fnc2_kernel.wasm',
        '/assets/plato112_learn.wasm',
        '/funcs/models.manifest.json',
        '/funcs/light.base.func',
        '/funcs/ettin.vocab.json',
        '/funcs/intent.base.func',
        '/funcs/minilm6.vocab.txt',
        '/funcs/booking.func',
        '/funcs/invoice.func',
        '/funcs/support.func',
        '/funcs/editor.func',
        '/funcs/commerce.func',
    ]:
        assert_http_ok(base_url, asset_path)


def attach_network_and_error_guards(page, base_url: str):
    errors: list[str] = []
    requested_urls: list[str] = []

    def on_request(req):
        requested_urls.append(req.url)
        if req.url.startswith('http') and not req.url.startswith(base_url):
            errors.append(f'external request: {req.url[:140]}')

    def on_response(resp):
        if resp.status >= 400:
            errors.append(f'http {resp.status}: {resp.url[:140]}')

    def on_pageerror(exc):
        errors.append(f'pageerror: {str(exc)[:220]}')

    def on_console(msg):
        if msg.type == 'error':
            errors.append(f'console error: {msg.text[:220]}')

    page.on('request', on_request)
    page.on('response', on_response)
    page.on('pageerror', on_pageerror)
    page.on('console', on_console)
    return errors, requested_urls


def wait_for_route_ready(page, route: str):
    if route == '/':
        page.wait_for_function("document.getElementById('hero-json').textContent.trim().length > 0")
        page.wait_for_function("document.querySelectorAll('#hero-spans mark.span-hit').length >= 4")
        page.wait_for_function("document.getElementById('hero-code').textContent.trim().length > 0")
        page.wait_for_function("document.getElementById('setup-code').textContent.trim().length > 0")
    elif route == '/playground':
        page.wait_for_function("document.getElementById('ext-json').textContent.trim().length > 0")
        page.wait_for_function("document.querySelectorAll('#ext-spans mark.span-hit').length >= 4")
        page.wait_for_function("document.getElementById('ext-code').textContent.trim().length > 0")
    elif route == '/docs':
        page.wait_for_function("document.querySelectorAll('#docs-sidebar-list .doc-nav-btn').length === 13")
        page.wait_for_function("document.getElementById('doc-sig').textContent.trim().length > 0")
        page.wait_for_function("document.getElementById('specs-footprint-tbody').children.length >= 4")


def assert_meta_and_font(page, route: str):
    meta = page.evaluate("""() => {
      const get = (sel, attr = 'content') => document.querySelector(sel)?.getAttribute(attr) || '';
      return {
        favicon: get('link[rel="icon"]', 'href'),
        ogType: get('meta[property="og:type"]'),
        ogSite: get('meta[property="og:site_name"]'),
        ogTitle: get('meta[property="og:title"]'),
        ogDesc: get('meta[property="og:description"]'),
        ogImage: get('meta[property="og:image"]'),
        ogWidth: get('meta[property="og:image:width"]'),
        ogHeight: get('meta[property="og:image:height"]'),
        twCard: get('meta[name="twitter:card"]'),
        twTitle: get('meta[name="twitter:title"]'),
        twDesc: get('meta[name="twitter:description"]'),
        twImage: get('meta[name="twitter:image"]')
      };
    }""")
    assert meta['favicon'].endswith('/site/brand/icon/favicon.svg'), f'{route}: missing favicon.svg ({meta})'
    assert meta['ogType'], f'{route}: missing og:type'
    assert meta['ogSite'], f'{route}: missing og:site_name'
    assert meta['ogTitle'], f'{route}: missing og:title'
    assert meta['ogDesc'], f'{route}: missing og:description'
    assert 'og-image.png' in meta['ogImage'], f'{route}: og:image must reference og-image.png ({meta})'
    assert meta['ogWidth'] == '1200' and meta['ogHeight'] == '630', f'{route}: og:image dimensions mismatch ({meta})'
    assert meta['twCard'] == 'summary_large_image', f'{route}: twitter:card mismatch ({meta})'
    assert meta['twTitle'] and meta['twDesc'] and 'og-image.png' in meta['twImage'], f'{route}: missing twitter meta ({meta})'

    font_loaded = page.evaluate("""async () => {
      await document.fonts.ready;
      return Array.from(document.fonts)
        .filter(f => f.status === 'loaded')
        .map(f => f.family);
    }""")
    assert any('google sans flex' in fam.lower() or 'googlesansflex' in fam.lower() for fam in font_loaded), (
        f'{route}: GoogleSansFlex-Latin.ttf must be loaded, loaded fonts: {font_loaded}'
    )


def assert_common_view_invariants(page, route: str, width: int, height: int, requested_urls: list[str]):
    overflow_info = page.evaluate('[document.documentElement.scrollWidth, window.innerWidth]')
    assert overflow_info[0] <= overflow_info[1], (
        f'Horizontal overflow on {route} at {width}x{height}: {overflow_info}'
    )

    if width == 1280:
        header_h = page.evaluate("document.querySelector('.header-inner').getBoundingClientRect().height")
        assert header_h <= 64, f'Header wrapped on {route} at {width}x{height}: height={header_h}'

    # Lazy WASM: 0 .wasm / .func / vocab fetches on initial load
    heavy_fetches = [
        u for u in requested_urls
        if any(tok in u.lower() for tok in ['.wasm', '.func', 'vocab'])
    ]
    assert not heavy_fetches, f'Initial load of {route} must keep WASM/models lazy, fetched: {heavy_fetches}'

    if route == '/':
        assert page.locator('[data-hero-tab="preview"]').count() == 0, 'Removed [data-hero-tab="preview"] must not exist on /'
        assert page.locator('[data-hero-tab]').count() == 2, 'Expected strictly 2 hero tabs ([ extract ], [ intent ])'
    elif route == '/playground':
        assert page.locator('#runtime-pill').get_attribute('data-wasm') == 'lazy', (
            'Expected #runtime-pill[data-wasm="lazy"] on initial /playground load'
        )
        assert page.locator('#pane-preview').count() == 0, 'Removed #pane-preview must not exist'
        assert page.locator('#pane-compiler').count() == 0, 'Removed #pane-compiler must not exist'
        assert page.locator('[data-pg-tab="preview"]').count() == 0, 'Removed preview tab must not exist'
        assert page.locator('[data-pg-tab="compiler"]').count() == 0, 'Removed compiler tab must not exist'
    elif route == '/docs':
        assert page.locator('#docs-sidebar-list .doc-nav-btn').count() == 13, (
            'Expected strictly 13 .doc-nav-btn entries (4 primary + 9 @rosswaycaster/funcs/core)'
        )

    assert_meta_and_font(page, route)

    # Official brand SVGs loaded properly
    brand_imgs = page.evaluate("""() => {
      const selectors = [
        'img[src*="funcs-logo.svg"]',
        'img[src*="funcs-logo-on-dark.svg"]',
        'img[src*="funcs-mark.svg"]'
      ];
      return selectors.map(sel => {
        const els = Array.from(document.querySelectorAll(sel));
        return {
          sel,
          count: els.length,
          allLoaded: els.length > 0 && els.every(img => img.complete && img.naturalWidth > 0)
        };
      });
    }""")
    for item in brand_imgs:
        assert item['count'] > 0 and item['allLoaded'], (
            f'Brand SVG check failed on {route} at {width}x{height}: {item}'
        )

    body_text = page.evaluate('document.body.innerText')
    check_forbidden_terms(body_text, f'{route} at {width}x{height}')


def audit_links_and_fragments(browser, base_url: str):
    ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
    page = ctx.new_page()
    page.set_default_timeout(30000)
    errors, _ = attach_network_and_error_guards(page, base_url)
    try:
        links_by_page: dict[str, list[dict[str, str]]] = {}
        ids_by_path: dict[str, set[str]] = {}

        for route in ROUTES:
            page.goto(base_url.rstrip('/') + route)
            wait_for_route_ready(page, route)
            links_by_page[route] = page.evaluate("""() => {
              return Array.from(document.querySelectorAll('a[href]')).map(a => ({
                raw: a.getAttribute('href') || '',
                resolved: a.href
              }));
            }""")
            ids = page.evaluate("Array.from(document.querySelectorAll('[id]'), el => el.id)")
            ids_by_path[route] = set(ids)

        checked_paths: set[str] = set()
        for source_route, links in links_by_page.items():
            for link in links:
                resolved = link['resolved']
                # Allow documented mirror links only if external reference links exist?
                # No external requests should occur; anchor hrefs should be either same-origin or https mirror doc links if any.
                if not resolved.startswith(base_url):
                    assert resolved.startswith((
                        'https://github.com/rosswaycaster/funcs',
                        'https://huggingface.co/funcs-com/'
                    )), f'Unexpected external <a href> on {source_route}: {link}'
                    continue
                parsed = urllib.parse.urlparse(resolved)
                target_path = parsed.path or '/'
                if target_path not in checked_paths:
                    assert_http_ok(base_url, target_path)
                    checked_paths.add(target_path)
                if parsed.fragment:
                    if target_path not in ids_by_path:
                        page.goto(base_url.rstrip('/') + target_path)
                        ids = page.evaluate("Array.from(document.querySelectorAll('[id]'), el => el.id)")
                        ids_by_path[target_path] = set(ids)
                    assert parsed.fragment in ids_by_path[target_path], (
                        f'Broken fragment #{parsed.fragment} linked from {source_route} -> {target_path}'
                    )

        assert not errors, f'Errors during link/fragment audit: {errors}'
    finally:
        ctx.close()


def run_desktop_landing_interactions(page, base_url: str, screenshot_dir: str | None):
    page.goto(base_url.rstrip('/') + '/')
    wait_for_route_ready(page, '/')

    assert page.locator('#hero-spans mark.span-hit').count() >= 4
    hero_json_text = page.locator('#hero-json').text_content() or ''
    assert page.locator('#hero-status-pill').inner_text() == 'resolved'
    assert 'nadia@northstar.io' in hero_json_text
    hero_code_text = page.locator('#hero-code').text_content() or ''
    assert "from '@rosswaycaster/funcs'" in hero_code_text
    assert page.locator('#install-copy-btn code').inner_text() == 'npm install @rosswaycaster/funcs'
    assert 'extract' in hero_code_text and 'contact' in hero_code_text
    call = page.locator('#hero-call')
    assert call.is_visible() and call.text_content() in hero_code_text
    assert 'required: true' in call.inner_text()

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_home.png'))

    note = page.locator('#hero-input')
    original = note.input_value()
    page.locator('#hero-json .budget').press('Enter')
    assert note.evaluate('el => el.value.slice(el.selectionStart, el.selectionEnd)') == '$250'
    page.keyboard.type('$720')
    assert '"budget": 720' in page.locator('#hero-json').text_content()
    assert '$720' in page.locator('#hero-spans').text_content()
    page.locator('#hero-show-code').click()
    assert '$720' in page.locator('#hero-code').inner_text()
    page.locator('#hero-close-code').click()
    note.fill(original.replace('$250', 'pending'))
    assert 'budget' in call.locator('.missing-field').inner_text()
    assert 'budget' in page.locator('#hero-question').inner_text()
    assert page.locator('#hero-status-pill').inner_text() == 'partial'
    note.fill(original)
    assert not call.locator('.missing-field').count()
    note.fill('')
    assert page.locator('#hero-status-pill').inner_text() == 'unknown'
    page.locator('#hero-reset').click()
    assert note.input_value() == original
    page.locator('#hero-next').click()
    edited = note.input_value()
    assert edited and edited != original

    # Intent loads on demand, then matches edits without a second click.
    page.locator('[data-hero-tab="intent"]').click()
    assert page.locator('#hero-intent-run').is_visible()
    assert 'intent' in (page.locator('#hero-code').text_content() or '')
    switches = page.get_by_role('switch')
    assert switches.count() == 4
    flatten = page.get_by_role('switch', name='Flatten Image')
    assert flatten.get_attribute('aria-checked') == 'false'
    page.locator('#command-expand').click()
    assert switches.count() == 14
    page.locator('#command-expand').click()
    assert switches.count() == 4
    page.locator('#hero-intent-run').click()
    page.wait_for_function(
        "document.getElementById('hero-json').textContent.includes('Duplicate Selection')",
        timeout=30000,
    )

    # Switching off the matched command must block the same request.
    request = note.input_value()
    duplicate = page.get_by_role('switch', name='Duplicate Selection')
    duplicate.press('Space')
    page.wait_for_selector('#command-list li[data-outcome="blocked"]')
    assert note.input_value() == request
    assert page.locator('#hero-status-pill').inner_text() == 'unavailable'
    assert 'disabled: [0, 2]' in call.inner_text()
    assert call.inner_text() in page.locator('#hero-code').text_content()
    duplicate.click()
    page.wait_for_selector('#command-list li[data-outcome="matched"]')
    assert page.locator('#hero-status-pill').inner_text() == 'resolved'

    page.locator('#command-list .command-example').filter(has_text='Flatten Image').click()
    page.wait_for_function(
        "document.getElementById('hero-json').textContent.includes('Flatten Image')"
    )
    assert page.locator('#hero-status-pill').inner_text() == 'unavailable'
    flatten.click()
    page.wait_for_selector('#command-list li[data-outcome="matched"]')
    assert 'disabled: []' in call.inner_text()
    assert page.locator('#hero-status-pill').inner_text() == 'resolved'

    # Each example request should resolve to its own row when enabled.
    page.locator('#command-expand').click()
    for row in page.locator('#command-list li').all():
        row.locator('.command-example').click()
        page.wait_for_selector('#command-list li[data-outcome="matched"]', timeout=5000)
        assert row.get_attribute('data-outcome') == 'matched', row.inner_text()
    page.locator('#command-expand').click()
    note.fill('Flatten this image')
    page.wait_for_function("document.getElementById('hero-json').textContent.includes('Flatten Image')")
    page.locator('[data-hero-tab="extract"]').click()
    assert note.input_value() == edited
    page.locator('[data-hero-tab="intent"]').click()
    assert note.input_value().startswith('Flatten')

    # The complete example includes the same call shown in the live panel.
    assert call.is_visible() and 'intent.create' in call.inner_text()
    assert call.inner_text() in page.locator('#hero-code').text_content()
    page.locator('#hero-show-code').click()
    assert page.locator('#hero-full-code').is_visible()
    assert 'intent.create' in (page.locator('#hero-full-code-pre').text_content() or '')

    page.locator('#hero-close-code').click()
    assert not page.locator('#hero-full-code').is_visible()
    assert page.locator('#hero-live-panel').is_visible()
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')

    # Navigate via header links to /playground and /docs
    page.locator('.top-nav a[href="/playground"]').click()
    page.wait_for_url(f'{base_url.rstrip("/")}/playground')
    wait_for_route_ready(page, '/playground')

    page.locator('.top-nav a[href="/docs"]').click()
    page.wait_for_url(f'{base_url.rstrip("/")}/docs')
    wait_for_route_ready(page, '/docs')


def run_desktop_playground_interactions(page, base_url: str, screenshot_dir: str | None):
    page.goto(base_url.rstrip('/') + '/playground')
    wait_for_route_ready(page, '/playground')

    # --- 1. EXTRACT (#pane-extract) ---
    assert page.locator('#runtime-pill').get_attribute('data-wasm') == 'lazy'
    assert 'UTF-16 verified' in (page.locator('#ext-slice-check').text_content() or '')
    ext_sync_json = page.locator('#ext-json').text_content() or ''
    assert 'resolved' in ext_sync_json and 'nadia@northstar.io' in ext_sync_json

    # Switch to cartridge (booking.func) -> click #ext-run -> wait for ORD-5501 + loaded WASM
    page.locator('[data-ext-engine="cartridge"]').click()
    page.locator('[data-ext-domain="booking"]').click()
    page.locator('#ext-run').click()
    page.wait_for_function(
        "document.getElementById('ext-json').textContent.includes('ORD-5501')",
        timeout=30000,
    )
    page.wait_for_function(
        "document.getElementById('runtime-pill').getAttribute('data-wasm') === 'loaded'",
        timeout=30000,
    )
    assert 'UTF-16 verified' in (page.locator('#ext-slice-check').text_content() or '')

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_playground_extract.png'))

    # Verify invoice.func & support.func tabs work cleanly
    for domain_key, expected_token in [('invoice', 'RCP-8812'), ('support', 'SUP-912')]:
        page.locator(f'[data-ext-domain="{domain_key}"]').click()
        page.locator('#ext-run').click()
        page.wait_for_function(
            f"document.getElementById('ext-json').textContent.includes({expected_token!r})",
            timeout=30000,
        )
        assert 'UTF-16 verified' in (page.locator('#ext-slice-check').text_content() or '')

    # Switch to zeroshot (light.base.func) -> verify execution
    page.locator('[data-ext-domain="booking"]').click()
    page.locator('[data-ext-engine="zeroshot"]').click()
    page.locator('#ext-run').click()
    page.wait_for_function(
        """() => {
          const banner = document.getElementById('ext-banner').textContent;
          const raw = document.getElementById('ext-json').textContent.trim();
          if (!raw || /loading|running/i.test(banner)) return false;
          try {
            const parsed = JSON.parse(raw);
            return ['resolved', 'partial', 'unknown', 'escalate'].includes(parsed.status);
          } catch {
            return false;
          }
        }""",
        timeout=30000,
    )
    assert 'UTF-16 verified' in (page.locator('#ext-slice-check').text_content() or '')

    # Switch back to cartridge -> run .learn() -> verify updated memory + download + reset
    page.locator('[data-ext-engine="cartridge"]').click()
    page.locator('[data-ext-domain="booking"]').click()
    page.locator('#ext-run').click()
    page.wait_for_function(
        "document.getElementById('ext-json').textContent.includes('ORD-5501')",
        timeout=25000,
    )

    is_drawer_open = page.locator('#ext-teach-drawer').evaluate('el => el.open')
    if not is_drawer_open:
        page.locator('#ext-teach-drawer summary').click()
    page.locator('#ext-learn-span').fill('Leave at dock B')
    page.locator('#ext-learn-run').click()
    page.wait_for_function(
        "!document.getElementById('ext-mem-badge').textContent.includes('0 B / 16 KB')",
        timeout=25000,
    )
    page.wait_for_function(
        """() => {
          const t = document.getElementById('ext-json').textContent;
          return t.includes('ORD-5501') && t.includes('Leave at dock B');
        }""",
        timeout=25000,
    )
    with page.expect_download() as ext_dl_info:
        page.locator('#ext-mem-dl').click()
    ext_dl = ext_dl_info.value
    assert ext_dl.suggested_filename.endswith('.mem.func'), f'Unexpected filename: {ext_dl.suggested_filename}'

    page.locator('#ext-mem-reset').click()
    page.wait_for_function(
        "document.getElementById('ext-mem-badge').textContent.includes('0 B / 16 KB')",
        timeout=15000,
    )

    # --- 2. INTENT (#pane-intent) ---
    page.locator('[data-pg-tab="intent"]').click()
    page.wait_for_function("document.querySelectorAll('#cmdk-list .cmdk-item').length === 14")
    page.locator('#cmdk-run').click()
    page.wait_for_function(
        "document.getElementById('cmdk-footer').textContent.includes('Duplicate Selection')",
        timeout=30000,
    )
    assert page.locator('#cmdk-list .cmdk-item.is-selected').count() == 1

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_playground_intent.png'))

    # Disabled guard preset
    page.locator('#cmdk-presets button', has_text='Disabled guard').click()
    page.wait_for_function(
        "document.getElementById('cmdk-footer').textContent.includes('Blocked')",
        timeout=20000,
    )
    assert page.locator('#cmdk-list .cmdk-item.is-blocked').count() == 1

    # Ambiguous + escalateBelow 0.85 -> escalate, then reset tau to 0
    page.locator('#cmdk-presets button', has_text='Ambiguous').click()
    page.wait_for_function(
        "!/running|loading/i.test(document.getElementById('cmdk-footer').textContent)",
        timeout=20000,
    )
    page.locator('#cmdk-tau-group button[data-tau="0.85"]').click()
    page.wait_for_function(
        "/escalate/i.test(document.getElementById('cmdk-footer').textContent)",
        timeout=20000,
    )
    page.locator('#cmdk-tau-group button[data-tau="0"]').click()
    page.wait_for_function(
        "!/running|loading/i.test(document.getElementById('cmdk-footer').textContent)",
        timeout=20000,
    )

    # Live .learn() + persistence across page.reload() + #learn-recall + download + reset
    page.locator('#learn-phrase').fill('nuke this frame')
    page.locator('#learn-target').select_option(label='Delete Selection')
    page.locator('#learn-teach').click()
    page.wait_for_function(
        "!document.getElementById('learn-storage-badge').textContent.includes('0 B / 16 KB')",
        timeout=20000,
    )

    page.reload()
    wait_for_route_ready(page, '/playground')
    page.locator('[data-pg-tab="intent"]').click()
    page.wait_for_function(
        "!document.getElementById('learn-storage-badge').textContent.includes('0 B / 16 KB')",
        timeout=15000,
    )
    assert page.locator('#runtime-pill').get_attribute('data-wasm') == 'lazy'
    page.locator('#learn-phrase').fill('nuke this frame')
    page.locator('#learn-recall').click()
    page.wait_for_function(
        "document.getElementById('cmdk-footer').textContent.includes('Matched: Delete Selection')",
        timeout=25000,
    )
    with page.expect_download() as intent_dl_info:
        page.locator('#learn-mem-dl').click()
    intent_dl = intent_dl_info.value
    assert intent_dl.suggested_filename.endswith('.mem.func'), f'Unexpected filename: {intent_dl.suggested_filename}'

    page.locator('#learn-reset').click()
    page.wait_for_function(
        "document.getElementById('learn-storage-badge').textContent.includes('0 B / 16 KB')",
        timeout=15000,
    )

    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    check_forbidden_terms(page.evaluate('document.body.innerText'), '/playground post-interactions')


def run_desktop_docs_interactions(page, base_url: str, screenshot_dir: str | None):
    page.goto(base_url.rstrip('/') + '/docs')
    wait_for_route_ready(page, '/docs')

    total_btns = page.locator('#docs-sidebar-list .doc-nav-btn').count()
    assert total_btns == 13, f'Expected strictly 13 .doc-nav-btn entries, got {total_btns}'

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_docs.png'))

    # Search filter & clear
    page.locator('#docs-search').fill('extract')
    filtered_btns = page.locator('#docs-sidebar-list .doc-nav-btn').count()
    assert 1 <= filtered_btns < total_btns, f'Unexpected search result count for extract: {filtered_btns}'
    page.locator('#docs-search').fill('')
    assert page.locator('#docs-sidebar-list .doc-nav-btn').count() == total_btns

    # Verify primary + secondary @rosswaycaster/funcs/core sandboxes work cleanly
    for fn_name, expected_sub in [
        ('extract', 'resolved'),
        ('configure', 'modelBaseUrl'),
        ('resolve', 'resolved'),
        ('targets', 'resolved'),
        ('pipe', 'resolved'),
        ('compose', 'resolved'),
    ]:
        page.locator(f'#docs-sidebar-list .doc-nav-btn[data-fn="{fn_name}"]').click()
        page.locator('#doc-try-run').click()
        page.wait_for_function(
            f"document.getElementById('doc-try-result').textContent.includes({expected_sub!r})",
            timeout=15000,
        )
        sandbox_out = page.locator('#doc-try-result').text_content() or ''
        assert not sandbox_out.startswith('Error:'), f'/docs sandbox error for {fn_name}: {sandbox_out}'
        check_forbidden_terms(sandbox_out, f'/docs #doc-try-result ({fn_name})')

    # Lazy intent sandbox
    page.locator('#docs-sidebar-list .doc-nav-btn[data-fn="intent"]').click()
    page.locator('#doc-try-run').click()
    page.wait_for_function(
        "document.getElementById('doc-try-result').textContent.includes('resolved')",
        timeout=30000,
    )

    # Verify #cli and #specs content (including 2-mirror HF + GitHub Releases preservation)
    cli_text = page.locator('#cli').inner_text()
    specs_text = page.locator('#specs').inner_text()
    combined = f'{cli_text}\n{specs_text}'
    assert 'npx @rosswaycaster/funcs pull' in cli_text, 'Missing npx @rosswaycaster/funcs pull in #cli'
    assert 'npm install @rosswaycaster/funcs' in cli_text, 'Missing scoped npm install in #cli'
    assert 'github.com/rosswaycaster/funcs' in combined, 'Missing GitHub Releases mirror in #cli/#specs'
    assert 'huggingface.co/funcs-com/' in combined, 'Missing Hugging Face mirror in #cli/#specs'
    check_forbidden_terms(combined, '/docs #cli/#specs')
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')


def main():
    env = os.environ.copy()
    env['PORT'] = '0'
    screenshot_dir = env.get('FUNCS_SCREENSHOT_DIR')
    if screenshot_dir:
        Path(screenshot_dir).mkdir(parents=True, exist_ok=True)

    proc = subprocess.Popen(
        ['node', 'scripts/serve-site.mjs'],
        cwd=ROOT,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    try:
        url = proc.stdout.readline().strip()
        if not url:
            stderr_out = proc.stderr.read()
            raise RuntimeError(f'serve-site.mjs failed to emit URL: {stderr_out}')
        assert url.startswith('http://127.0.0.1:') and url.endswith('/'), f'Unexpected server URL: {url!r}'

        # 1. HTTP security, clean routes & exact MIME checks
        verify_http_security_and_assets(url)

        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=CHROME, headless=True)
            try:
                # 2. Multi-viewport baseline verification across /, /playground, /docs
                for width, height in VIEWPORTS:
                    for route in ROUTES:
                        ctx = browser.new_context(viewport={'width': width, 'height': height})
                        page = ctx.new_page()
                        page.set_default_timeout(30000)
                        errors, requested_urls = attach_network_and_error_guards(page, url)
                        try:
                            page.goto(url.rstrip('/') + route)
                            wait_for_route_ready(page, route)
                            assert_common_view_invariants(page, route, width, height, requested_urls)

                            if screenshot_dir:
                                if width == 390 and route == '/':
                                    page.screenshot(path=str(Path(screenshot_dir) / 'mobile_home_390.png'))
                                elif width == 390 and route == '/playground':
                                    page.screenshot(path=str(Path(screenshot_dir) / 'mobile_playground_390.png'))
                                elif width == 320 and route == '/':
                                    page.screenshot(path=str(Path(screenshot_dir) / 'mobile_home_320.png'))

                            assert not errors, f'Browser errors on {route} at {width}x{height}: {errors}'
                        finally:
                            ctx.close()
                    print(f'site-test {width}x{height} baseline OK (3 views, 0 errors, 0 overflow, lazy WASM)')

                # 3. Exhaustive link & fragment audit
                audit_links_and_fragments(browser, url)
                print('site-test link & fragment audit OK')

                # 4. End-to-end interactive demo assertions (1280x900)
                ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
                page = ctx.new_page()
                page.set_default_timeout(30000)
                errors, requested_urls = attach_network_and_error_guards(page, url)
                try:
                    run_desktop_landing_interactions(page, url, screenshot_dir)
                    run_desktop_playground_interactions(page, url, screenshot_dir)
                    run_desktop_docs_interactions(page, url, screenshot_dir)
                    assert not errors, f'Browser errors during desktop interactive demos: {errors}'
                    assert any('/funcs/light.base.func' in u for u in requested_urls), (
                        'Expected localhost playground to fetch /funcs/light.base.func'
                    )
                    assert any('/funcs/intent.base.func' in u for u in requested_urls), (
                        'Expected localhost playground/home to fetch /funcs/intent.base.func'
                    )
                    assert any(
                        ('/cartridges/' in u or '/funcs/' in u) and u.endswith('booking.func')
                        for u in requested_urls
                    ), 'Expected localhost playground to fetch booking.func'
                finally:
                    ctx.close()
                print('site-test 1280x900 interactive demos OK')
            finally:
                browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=8)
        except subprocess.TimeoutExpired:
            proc.kill()
            proc.wait(timeout=5)


if __name__ == '__main__':
    main()

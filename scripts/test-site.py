from pathlib import Path
from playwright.sync_api import sync_playwright
import base64
import os
import json
import re
import struct
import subprocess
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
MAC_CHROME = Path('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
CHROME = os.getenv('FUNCS_CHROME_PATH') or (str(MAC_CHROME) if MAC_CHROME.is_file() else None)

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
    'decide()',
    'TinyDecide',
    'Reader · preview',
    'Compact · preview',
    'Hybrid · preview',
    'stage:readers',
    'stage:compact',
    'compilePreview',
    'TaskSpec Compiler',
    '[ preview ]',
    '[ compiler ]',
    'models.funcs.com',
    'Cloudflare R2',
]
FORBIDDEN_RE = re.compile(r'\bmilestone\s+\d+\b', re.IGNORECASE)

VIEWPORTS = [(1280, 900), (390, 844), (320, 700)]
ROUTES = ['/', '/playground', '/trainer', '/docs']
DOC_COUNT = 13  # 4 primary exports and 9 core utilities
DOC_PAGES = DOC_COUNT + 6  # Overview and five guides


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
        '/cartridges/intent-editor.func',
        '/cartridges/intent-commerce.func',
        '/cartridges/editor.func',
        '/cartridges/commerce.func',
    ]:
        assert_http_ok(base_url, cart_file, expected_mime='application/octet-stream')

    for tier in ['light', 'standard', 'pro']:
        for task in ['booking', 'invoice', 'support']:
            assert_http_ok(base_url, f'/cartridges/{tier}-{task}.func', expected_mime='application/octet-stream')

    for html_route in [
        '/',
        '/playground',
        '/docs',
        '/site/index.html',
        '/site/playground.html',
        '/trainer',
        '/site/trainer.html',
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
    elif route == '/trainer':
        page.wait_for_selector('#tr-welcome')
        assert page.is_hidden('#tr-editor') and page.locator('#tr-list mark').count() == 0
    elif route == '/docs':
        page.wait_for_function(f"document.querySelectorAll('#docs-sidebar-list .doc-nav-btn').length === {DOC_PAGES}")
        assert page.locator('#api-list a').count() == DOC_COUNT
        assert page.locator('#first-example').is_visible()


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
        assert page.locator('.compatibility a').all_text_contents() == [
            'Browser', 'Node.js', 'Mobile', 'MIT License'
        ]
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
        assert page.locator('#docs-sidebar-list .doc-nav-btn').count() == DOC_PAGES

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


def audit_links_and_fragments(browser, base_url: str, routes):
    ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
    page = ctx.new_page()
    page.set_default_timeout(30000)
    errors, _ = attach_network_and_error_guards(page, base_url)
    try:
        links_by_page: dict[str, list[dict[str, str]]] = {}
        ids_by_path: dict[str, set[str]] = {}

        for route in routes:
            page.goto(base_url.rstrip('/') + route)
            if route in ROUTES:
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
                        'https://huggingface.co/rosswaycaster/'
                    )), f'Unexpected external <a href> on {source_route}: {link}'
                    continue
                parsed = urllib.parse.urlparse(resolved)
                target_path = parsed.path or '/'
                if target_path not in checked_paths:
                    assert_http_ok(base_url, target_path)
                    checked_paths.add(target_path)
                if parsed.fragment:
                    if target_path == '/playground' and parsed.fragment not in ids_by_path[target_path]:
                        # Examples use the URL fragment to select a scenario.
                        page.goto(resolved)
                        wait_for_route_ready(page, target_path)
                        selected = page.locator('[data-example][aria-pressed="true"]')
                        assert selected.get_attribute('data-example') == parsed.fragment, link
                        continue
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


def check_static_pages(browser, base_url):
    ctx = browser.new_context(java_script_enabled=False, viewport={'width': 320, 'height': 700})
    try:
        page = ctx.new_page()
        robots = ctx.request.get(base_url + 'robots.txt')
        assert 'Sitemap: https://funcs.com/sitemap.xml' in robots.text()
        sitemap = ctx.request.get(base_url + 'sitemap.xml')
        assert 'application/xml' in sitemap.headers['content-type']
        urls = ET.fromstring(sitemap.body()).findall('.//{http://www.sitemaps.org/schemas/sitemap/0.9}loc')
        assert len(urls) == DOC_PAGES + 3
        positions = {}
        for entry in urls:
            canonical = entry.text
            route = urllib.parse.urlparse(canonical).path
            response = page.goto(base_url.rstrip('/') + route)
            assert response.status == 200, route
            assert page.locator('link[rel="canonical"]').get_attribute('href') == canonical
            assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth'), route
            if route.startswith('/docs'):
                assert page.locator('#docs-sidebar-list a:visible').count() == DOC_PAGES
                current = page.locator('#docs-sidebar-list [aria-current="page"]')
                assert current.get_attribute('href') == route
                assert page.locator('article h1').count() == 1
                if current.get_attribute('data-fn'):
                    assert page.locator('#doc-title').inner_text() == route.split('/')[-1]
                    assert 'import' in page.locator('#doc-example').inner_text()
                    assert page.locator('#doc-options-tbody tr').count() > 0
                page.evaluate('document.fonts.ready')
                for width in (320, 934, 1280):
                    page.set_viewport_size({'width': width, 'height': 989})
                    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (route, width)
                    layout = page.locator('article').evaluate('''el => {
                        const {x, y, width} = el.getBoundingClientRect()
                        return [x, y, width].map(Math.round)
                    }''')
                    assert layout == positions.setdefault(width, layout), (route, width, layout)
                    if route == '/docs/cartridges' and width > 820:
                        positions_y = page.locator('.docs-sidebar').evaluate('''sidebar =>
                            [0, 1, 300, 0].map(y => {
                                window.scrollTo(0, y)
                                return sidebar.getBoundingClientRect().top
                            })
                        ''')
                        assert max(positions_y) - min(positions_y) < 0.1, (width, positions_y)
                page.set_viewport_size({'width': 320, 'height': 700})
        print(f'site-test {len(urls)} static pages and sitemap OK without JavaScript')
        return [urllib.parse.urlparse(entry.text).path for entry in urls]
    finally:
        ctx.close()


def run_desktop_landing_interactions(page, base_url: str, screenshot_dir: str | None, requested_urls: list[str]):
    page.goto(base_url.rstrip('/') + '/')
    wait_for_route_ready(page, '/')

    assert page.locator('#hero-spans mark.span-hit').count() >= 4
    hero_json_text = page.locator('#hero-json').text_content() or ''
    assert page.locator('#hero-status-pill').inner_text() == 'resolved'
    assert 'nadia@example.com' in hero_json_text
    assert 'nadia@example.com' in page.locator('#hero-spans').inner_text()
    hero_code_text = page.locator('#hero-code').text_content() or ''
    assert 'nadia@example.com' in hero_code_text
    assert "from '@rosswaycaster/funcs'" in hero_code_text
    assert page.locator('#install-copy-btn code').inner_text() == 'npm install @rosswaycaster/funcs'
    assert 'extract' in hero_code_text and 'contact' in hero_code_text
    call = page.locator('#hero-call')
    assert call.is_visible() and call.text_content() in hero_code_text
    assert 'required: true' in call.inner_text()

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_home.png'))

    assert page.locator('a[href="#benchmarks"]').text_content() == 'Benchmarks ↓'
    page.locator('a[href="#benchmarks"]').click()
    speed_test = page.locator('#benchmark-title + p').inner_text()
    assert 'Funcs Light' in speed_test and '10 sample invoices' in speed_test
    assert page.locator('#bench-hint').inner_text() == '11.4 MB on first use'
    assert not page.locator('#bench-stats').is_visible()
    before_run = len(requested_urls)
    page.locator('#bench-run').click()
    page.locator('#bench-stats').wait_for(state='visible')
    for metric in ['bench-setup', 'bench-median']:
        assert re.fullmatch(r'\d+\.\d{1,2} (ms|s)', page.locator('#' + metric).inner_text())
    assert page.locator('#bench-count').inner_text() == '10'
    assert page.locator('#bench-run').inner_text() == 'Run again'
    run_requests = requested_urls[before_run:]
    assert any('/funcs/light.base.func' in url for url in run_requests)
    assert any('/cartridges/light-invoice.func' in url for url in run_requests)
    assert 'partial' not in page.locator('#benchmarks').inner_text()
    table = page.locator('#benchmarks table')
    columns = table.locator('thead th').all_text_contents()[1:]
    assert columns == ['Size', 'Median time', 'Precision', 'Recall']
    assert 'F1' not in page.locator('#benchmarks').inner_text()
    guide_links = page.locator('.architecture dt a')
    assert guide_links.all_text_contents() == ['Models', 'Cartridges', 'Memories']
    assert guide_links.evaluate_all('links => links.map(link => link.pathname)') == [
        '/docs/offline', '/docs/cartridges', '/docs/memories'
    ]
    assert page.locator('#score-context').inner_text().startswith(
        'Tested on 192 synthetic bookings, invoices and support tickets.'
    )
    assert page.locator('#score-context a[href="/docs/cartridges"]').inner_text() == 'Cartridge'
    assert ' '.join(page.locator('#score-definitions').inner_text().split()) == (
        'Precision is the share of returned values that were correct. '
        'Recall is the share of expected values the model found.'
    )
    assert page.locator('#score-method').inner_text() == 'Try the Funcs models in the Playground'
    assert page.locator('#benchmarks [data-sample], #score-recovery').count() == 0
    scores = [
        ('Funcs Light', '11.3 MB', '90 ms', 552, 744),
        ('Funcs Light + Cartridge', '11.4 MB', '74 ms', 1117, 1194),
        ('Funcs Standard', '19.4 MB', '232 ms', 665, 976),
        ('Funcs Standard + Cartridge', '19.5 MB', '168 ms', 1141, 1201),
        ('Funcs Pro', '38.8 MB', '745 ms', 661, 887),
        ('Funcs Pro + Cartridge', '39.0 MB', '513 ms', 1174, 1217),
        ('GLiNER2 Base', '834 MB', '110 ms', 1131, 1366),
        ('Qwen3 4B', '2.26 GB', '2,845 ms', 1167, 1349),
    ]
    assert table.locator('tbody tr').count() == len(scores)
    for row, (name, size, latency, correct, returned) in zip(table.locator('tbody tr').all(), scores):
        header = row.locator('th')
        assert header.text_content() == name
        cells = row.locator('td')
        assert [cell.get_attribute('data-label') for cell in cells.all()] == columns
        assert cells.all_text_contents() == [
            size, latency, f'{correct / returned:.1%}', f'{correct / 1267:.1%}'
        ]
    assert page.locator('#benchmarks details').count() == 0
    assert page.locator('#score-method a').get_attribute('href') == '/playground#invoice'
    assert page.locator('#how-it-works a[href="/docs/memories"]').inner_text() == 'Memories'
    assert page.locator('#how-it-works a[href="/docs/cartridges#train"]').inner_text() == 'Cartridge'
    trainer_link = page.locator('#setup-trainer a[href="/trainer"]')
    assert trainer_link.is_hidden()
    page.locator('[data-setup="cartridge"]').click()
    assert trainer_link.is_visible()
    assert page.locator('#how-it-works a[href="/docs/mobile#mobile-tasks"]').is_visible()
    setup = page.locator('#setup-code').inner_text()
    assert 'npx funcs train init hikes.json\nnpx funcs train hikes.json' in setup
    assert 'npx funcs train init calls.json --intent\nnpx funcs train calls.json' in setup
    page.locator('[data-setup="memory"]').click()
    assert trainer_link.is_hidden()
    assert "palette.learn(phrase, 'Duplicate Selection')" in page.locator('#setup-code').inner_text()
    page.locator('[data-setup="fallback"]').click()
    assert "match.route === 'escalate'" in page.locator('#setup-code').inner_text()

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

    # Sample the pending state synchronously, before the debounced match can finish.
    hero = page.locator('.hero-grid')
    initial_height = hero.bounding_box()['height']
    for expected in ('Export as PNG', 'Flatten Image', 'Flip Horizontal', 'Duplicate Selection'):
        pending_height = hero.evaluate("""el => {
            el.querySelector('#hero-next').click()
            if (el.querySelector('#hero-status-pill').textContent !== 'matching') throw Error('Expected matching')
            return el.getBoundingClientRect().height
        }""")
        assert pending_height == initial_height
        page.wait_for_function("label => document.querySelector('#hero-json').textContent.includes(label)", arg=expected)
        assert hero.bounding_box()['height'] == initial_height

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

    def check_source():
        # Verify the underlay preserves every character, including Unicode,
        # and the result row selects the corresponding UTF-16 range.
        source = page.locator('#ext-input')
        assert page.locator('#ext-spans').text_content() == source.input_value() + '\n'
        row = page.locator('#ext-fields button.field-row:visible').first
        row.click()
        selected = source.evaluate('el => el.value.slice(el.selectionStart, el.selectionEnd)')
        assert selected and selected in row.get_attribute('title')

    def check_schema_columns():
        rows = page.locator('#schema-fields > *')
        columns = rows.evaluate_all('rows => rows.map(row => Array.from(row.children, cell => cell.getBoundingClientRect().left))')
        assert len(columns) > 1 and len(columns[0]) == 3
        assert all(cols == columns[0] for cols in columns)
        assert rows.locator('input[type=checkbox]:enabled').count() == len(columns)

    def required(field):
        return page.locator('#schema-fields label').filter(has=page.get_by_text(field, exact=True)).locator('input')

    def wait_extraction(status):
        page.wait_for_function("status => document.getElementById('ext-status-pill').textContent === status", arg=status, timeout=10000)


    # --- 1. EXTRACT (#pane-extract) ---
    assert page.locator('#runtime-pill').get_attribute('data-wasm') == 'lazy'
    assert page.locator('#model-name').inner_text() == 'No model needed'
    assert 'JavaScript rules' in page.locator('#model-detail').inner_text()
    assert page.locator('#model-size').is_hidden()
    assert page.locator('#schema-options[open]').count() == 1
    assert page.locator('#ext-engine-group, [data-ext-engine]').count() == 0
    check_schema_columns()
    assert page.locator('#cmdk-size').text_content() == '18.0 MB total'
    check_source()
    ext_sync_json = page.locator('#ext-json').text_content() or ''
    assert 'resolved' in ext_sync_json and 'nadia@example.com' in ext_sync_json

    source = page.locator('#ext-input')
    source.fill('🚀 ' + source.input_value().replace('250 USD', 'pending'))
    check_source()
    assert 'budget' in page.locator('#ext-message').inner_text()
    budget = page.locator('#schema-fields label').filter(has_text='budget').locator('input')
    budget.uncheck()
    assert page.locator('#ext-status-pill').text_content() == 'resolved'
    page.locator('#pg-show-code').click()
    assert 'required: false' in page.locator('#ext-code').inner_text()
    page.keyboard.press('Escape')
    budget.check()
    page.locator('#ext-reset').click()
    page.locator('#pane-extract [data-view=json]').click()
    assert '250' in page.locator('#ext-json').inner_text()
    page.locator('#pane-extract [data-view=preview]').click()

    # Choosing a booking automatically runs its cartridge.
    page.locator('[data-example="booking"]').click()
    assert page.locator('#model-name').inner_text() == 'Funcs Light + booking Cartridge'
    page.wait_for_function("document.querySelector('#ext-banner').textContent.endsWith(' ms')")
    assert re.fullmatch(r'[0-9.]+ ms', page.inner_text('#ext-banner'))
    assert 'Setup took' in page.get_attribute('#ext-banner', 'title')
    check_schema_columns()
    assert page.locator('#schema-fields input').count() == 12
    assert page.locator('#schema-fields input:checked').count() == 3
    assert page.locator('#schema-options[open]').count() == 1
    page.wait_for_function(
        "document.getElementById('ext-json').textContent.includes('ORD-5501')",
        timeout=30000,
    )
    page.wait_for_function(
        "document.getElementById('runtime-pill').getAttribute('data-wasm') === 'loaded'",
        timeout=30000,
    )
    check_source()

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_playground_extract.png'))

    # The cartridge stays loaded when editing required fields, even on nested paths.
    booking_text = source.input_value()
    source.fill(booking_text.replace(' for Nadia Chen', ''))
    page.locator('#ext-run').click()
    wait_extraction('partial')
    assert 'customer' in page.locator('#ext-message').inner_text()
    required('customer').uncheck()
    wait_extraction('resolved')
    assert 'required: false' in page.locator('#ext-code').text_content().split('customer: {')[1].split('}')[0]
    source.fill(booking_text.replace(', postal code 97209', ''))
    required('destination.postalCode').check()
    wait_extraction('partial')
    assert 'destination.postalCode' in page.locator('#ext-message').inner_text()
    required('destination.postalCode').uncheck()
    wait_extraction('resolved')
    page.locator('#ext-reset').click()
    wait_extraction('resolved')

    # Verify invoice.func & support.func tabs work cleanly
    for domain_key, expected_token in [('invoice', 'RCP-8812'), ('support', 'SUP-912')]:
        page.locator(f'[data-example="{domain_key}"]').click()
        page.locator('#ext-run').click()
        page.wait_for_function(
            f"document.getElementById('ext-json').textContent.includes({expected_token!r})",
            timeout=30000,
        )
        check_source()
        assert page.locator('#model-name').inner_text() == f'Funcs Light + {domain_key} Cartridge'
        assert 'trained on examples' in page.locator('#model-detail').inner_text()
        check_schema_columns()
        assert page.locator('#schema-options[open]').count() == 1
        if domain_key == 'support':
            source.fill(source.input_value().replace(' do not escalate.', ''))
            required('escalationNeeded').check()
            wait_extraction('partial')
            assert 'escalationNeeded' in page.locator('#ext-message').inner_text()
            required('escalationNeeded').uncheck()
            wait_extraction('resolved')
        if domain_key == 'invoice':
            page.locator('#ext-fields summary', has_text='lineItems').click()
            page.locator('#ext-fields button', has_text='Espresso Filter Packs').click()
            assert source.evaluate('el => el.value.slice(el.selectionStart, el.selectionEnd)') == 'Espresso Filter Packs'
            # Each visible value has its own color, including individual line item cells.
            colors = page.locator('#ext-fields button.field-row').evaluate_all("""rows => rows.map(row => {
                const mark = document.querySelector('#ext-spans mark[data-color="' + row.dataset.color + '"]')
                return [getComputedStyle(row, '::before').backgroundColor, getComputedStyle(mark).backgroundColor]
            })""")
            assert len(colors) > 10 and len({color for color, _ in colors}) == len(colors)
            assert all(color == mark for color, mark in colors)
            id_color = page.locator('#ext-fields button', has_text='invoiceNumber').get_attribute('data-color')
            source.fill(source.input_value().replace('@ $18.00 = ', '').replace('@ $24.00 = ', ''))
            required('lineItems[].unitPrice').check()
            wait_extraction('partial')
            assert 'lineItems[0].unitPrice' in page.locator('#ext-message').inner_text()
            required('lineItems[].unitPrice').uncheck()
            wait_extraction('resolved')
            # The default and the copyable example should both work without a preview switch.
            assert page.locator('#ext-recovery, #ext-recovery-option').count() == 0
            assert 'Recover missing fields' not in page.locator('#pane-extract').inner_text()
            assert page.locator('#model-size').inner_text() == '11.4 MB total'
            page.locator('#ext-presets').select_option(label='Short invoice')
            page.wait_for_function("document.getElementById('ext-json').textContent.includes('F137')")
            short = json.loads(page.locator('#ext-json').text_content())['fields']
            assert (short['invoiceNumber'], short['total']) == ('F137', 209.41)
            assert 'await extractor.run(text)' in page.locator('#ext-code').text_content()
            assert 'recoverMissing' not in page.locator('#ext-code').text_content()
            check_source()
            # The invoice pass must preserve identical rows at distinct source offsets.
            source.fill('Vendor: Pine Studio\nInvoice #0042\nQty | Service | Amount | Price\n'
                        '2 | Fabric | 18 | 9\n2 | Fabric | 18 | 9\nGrand total USD 36')
            page.locator('#ext-run').click()
            page.wait_for_function("document.getElementById('ext-json').textContent.includes('Fabric')")
            result = json.loads(page.locator('#ext-json').text_content())['fields']
            row = {'description': 'Fabric', 'qty': 2, 'unitPrice': 9, 'lineTotal': 18}
            assert result['lineItems'] == [row, row]
            assert (result['invoiceNumber'], result['vendor'], result['total']) == ('0042', 'Pine Studio', 36)
            check_source()
            # Long receipts go beyond the fixed palette. A notes span can overlap
            # prices, so focus each row to check its own source and swatch.
            source.fill('Vendor: Pine Studio\nInvoice #0042\nQty | Service | Amount | Price\n'
                        '2 | Birch | 18 | 9\n1 | Ash | 12 | 12\n3 | Oak | 30 | 10\n'
                        '1 | Pine | 20 | 20\n4 | Cedar | 40 | 10\n2 | Beech | 20 | 10\nGrand total USD 140')
            page.locator('#ext-run').click()
            page.wait_for_function("document.getElementById('ext-json').textContent.includes('Beech')")
            page.locator('#ext-fields summary', has_text='lineItems').click()
            page.wait_for_function("!document.querySelector('#ext-spans mark.is-muted')")
            colors = page.locator('#ext-fields button.field-row').evaluate_all("""rows => rows.map(row => {
                row.focus()
                const mark = document.querySelector('#ext-spans mark.is-active')
                return [getComputedStyle(row, '::before').backgroundColor,
                    getComputedStyle(mark).backgroundColor, row.title.includes(mark.textContent)]
            })""")
            assert len(colors) > 24 and len({color for color, _, _ in colors}) == len(colors)
            assert all(color == mark and matches for color, mark, matches in colors)
            # The Net 30 example and its code use the same invoice cartridge.
            page.locator('#ext-presets').select_option(label='Net 30 invoice')
            page.wait_for_function("document.getElementById('ext-json').textContent.includes('INV-2026-104')")
            invoice = json.loads(page.locator('#ext-json').text_content())
            assert invoice['status'] == 'resolved' and invoice['fields']['invoiceNumber'] == 'INV-2026-104'
            code = page.locator('#ext-code').text_content()
            assert 'await extract.create(' in code and 'recoverMissing' not in code
            assert "cartridge: 'invoice'" in code
            assert page.locator('#ext-fields button', has_text='invoiceNumber').get_attribute('data-color') == id_color
            page.locator('#ext-fields button', has_text='invoiceNumber').click()
            assert source.evaluate('el => el.value.slice(el.selectionStart, el.selectionEnd)') == 'INV-2026-104'

    # Switching back to notes restores the rules example.
    page.locator('[data-example="notes"]').click()
    assert page.locator('#model-name').inner_text() == 'No model needed'
    assert page.locator('#ext-teach-drawer').is_hidden()
    assert page.locator('#ext-run').is_hidden()
    assert 'cartridge:' not in page.locator('#ext-code').text_content()
    check_source()

    # Return to bookings and verify learning, memory download and reset.
    page.locator('[data-example="booking"]').click()
    page.wait_for_function(
        "document.getElementById('ext-json').textContent.includes('ORD-5501')",
        timeout=25000,
    )

    assert not required('customer').is_checked()
    required('customer').check()
    wait_extraction('resolved')
    is_drawer_open = page.locator('#ext-teach-drawer').evaluate('el => el.open')
    if not is_drawer_open:
        page.locator('#ext-teach-drawer summary').click()
    page.locator('#ext-learn-span').fill('Leave at dock B')
    page.locator('#ext-learn-run').click()
    page.wait_for_function(
        "document.getElementById('ext-mem-badge').textContent.includes('KB in this tab')",
        timeout=25000,
    )
    page.wait_for_function(
        """() => {
          const t = document.getElementById('ext-json').textContent;
          return t.includes('ORD-5501') && t.includes('Leave at dock B');
        }""",
        timeout=25000,
    )
    before_toggle = page.locator('#ext-mem-badge').inner_text()
    required('customer').uncheck()
    page.wait_for_function("document.getElementById('ext-json').textContent.includes('ORD-5501')")
    assert page.locator('#ext-mem-badge').inner_text() == before_toggle
    with page.expect_download() as ext_dl_info:
        page.locator('#ext-mem-dl').click()
    ext_dl = ext_dl_info.value
    assert ext_dl.suggested_filename.endswith('.mem.func'), f'Unexpected filename: {ext_dl.suggested_filename}'

    page.locator('#ext-mem-reset').click()
    page.wait_for_function(
        "document.getElementById('ext-mem-badge').textContent.includes('No corrections')",
        timeout=15000,
    )

    # --- 2. INTENT (#pane-intent) ---
    page.locator('[data-example="match"]').click()
    page.wait_for_function("document.querySelectorAll('#cmdk-list .cmdk-item').length === 14")
    page.wait_for_function(
        "document.getElementById('cmdk-footer').textContent.includes('Duplicate Selection')",
        timeout=30000,
    )
    assert page.locator('#cmdk-list .cmdk-item.is-selected').count() == 1

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_playground_intent.png'))

    # Disabled guard preset
    page.locator('#cmdk-presets button', has_text='Disabled command').click()
    page.wait_for_function(
        "document.getElementById('cmdk-footer').textContent.includes('Blocked')",
        timeout=20000,
    )
    assert page.locator('#cmdk-list .cmdk-item.is-blocked').count() == 1

    page.locator('#cmdk-commands summary').click()
    switch = page.get_by_role('switch', name='Flatten Image')
    switch.click()
    page.wait_for_function("document.getElementById('cmdk-footer').textContent.includes('Matched: Flatten Image')")
    page.locator('#pane-intent [data-view=json]').click()
    assert 'flatten_image' in page.locator('#cmdk-json').inner_text()
    page.locator('#pane-intent [data-view=preview]').click()
    switch.click()
    page.locator('#cmdk-commands summary').click()
    page.locator('summary').filter(has_text='Confidence threshold').click()

    # Ambiguous + escalateBelow 0.85 -> escalate, then reset tau to 0
    page.locator('#cmdk-presets button', has_text='Ambiguous').click()
    page.wait_for_function(
        "!/running|loading/i.test(document.getElementById('cmdk-footer').textContent)",
        timeout=20000,
    )
    page.locator('#cmdk-tau-group button[data-tau="0.85"]').click()
    page.wait_for_function(
        "/needs review/i.test(document.getElementById('cmdk-footer').textContent)",
        timeout=20000,
    )
    page.locator('#cmdk-tau-group button[data-tau="0"]').click()
    page.wait_for_function(
        "!/running|loading/i.test(document.getElementById('cmdk-footer').textContent)",
        timeout=20000,
    )

    # Live .learn() + persistence across page.reload() + #learn-recall + download + reset
    page.locator('#cmdk-teach summary').click()
    page.locator('#learn-phrase').fill('nuke this frame')
    page.locator('#learn-target').select_option(label='Delete Selection')
    page.locator('#learn-teach').click()
    page.wait_for_function(
        "!document.getElementById('learn-storage-badge').textContent.includes('0 B saved')",
        timeout=20000,
    )

    page.reload()
    wait_for_route_ready(page, '/playground')
    assert page.locator('#pane-intent').is_visible()
    page.wait_for_function(
        "!document.getElementById('learn-storage-badge').textContent.includes('0 B saved')",
        timeout=15000,
    )
    assert page.locator('#runtime-pill').get_attribute('data-wasm') == 'lazy'
    page.locator('#cmdk-teach summary').click()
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

    # The guide has its own command list, threshold and corrections.
    stored = page.evaluate("JSON.stringify(localStorage)")
    page.click('[data-example="memories"]')
    page.wait_for_function("document.querySelector('#cmdk-status-pill').textContent === 'unknown'")
    assert page.locator('#cmdk-size').text_content() == '17.9 MB total'
    assert page.locator('#cmdk-teach[open]').count() == 1
    assert page.input_value('#cmdk-input') == page.input_value('#learn-phrase') == 'one more like this'
    assert page.input_value('#learn-target') == 'Duplicate Selection'
    page.click('#learn-teach')
    page.wait_for_function("document.querySelector('#cmdk-footer').textContent.includes('Matched: Duplicate Selection')")
    page.click('#learn-reset')
    page.wait_for_function("document.querySelector('#cmdk-status-pill').textContent === 'unknown'")
    assert page.evaluate("JSON.stringify(localStorage)") == stored
    page.click('[data-example="match"]')
    page.click('#cmdk-teach summary')
    assert page.input_value('#learn-target') == 'delete_selection'
    page.click('#learn-recall')
    page.wait_for_function("document.querySelector('#cmdk-footer').textContent.includes('Matched: Delete Selection')")
    page.locator('#learn-reset').click()
    page.wait_for_function(
        "document.getElementById('learn-storage-badge').textContent.includes('0 B saved')",
        timeout=15000,
    )

    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    check_forbidden_terms(page.evaluate('document.body.innerText'), '/playground post-interactions')


def run_trainer(page, screenshot_dir):
    page.click('[data-example="notes"]')
    assert page.get_attribute('#pg-train', 'href') == '/trainer'
    page.click('[data-example="match"]')
    assert page.get_attribute('#pg-train', 'href') == '/trainer#intent'
    assert page.get_attribute('.top-nav a[href^="/trainer"]', 'href') == '/trainer#intent'
    page.click('#pg-train')
    page.wait_for_url('**/trainer#intent')
    wait_for_route_ready(page, '/trainer')
    page.wait_for_selector('#tr-intent[aria-pressed="true"]')
    assert page.get_attribute('#tr-guide', 'href') == '/docs/cartridges#train-commands'
    page.click('#tr-extract')
    assert page.get_attribute('#tr-guide', 'href') == '/docs/cartridges#train-fields'
    assert page.url.endswith('/trainer')
    page.click('#tr-create')
    assert page.locator('#tr-fields input').first.input_value() == ''
    page.click('#tr-close')
    page.click('#tr-load')
    page.wait_for_selector('#tr-list mark')
    assert page.locator('#tr-labels input').count() == 3
    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_trainer.png'))

    # Exercise the visual editor, including repeated words and validation.
    page.click('#tr-add')
    page.fill('#tr-text', 'I saw 2 robins near the 2 birches.')
    page.locator('#tr-text').evaluate('el => el.setSelectionRange(6, 7)')
    page.locator('#tr-labels button').first.click()
    assert page.locator('#tr-labels input').first.input_value() == '2'
    page.locator('#tr-labels input').nth(1).fill('not found')
    page.click('#tr-start')
    page.wait_for_selector('#tr-error:not(:empty)')
    assert 'species' in page.inner_text('#tr-error')
    page.click('#tr-delete')
    page.click('#tr-test')
    assert page.locator('#tr-number').text_content() == 'Test example 1'
    page.click('#tr-examples')
    with page.expect_download() as download:
        page.click('#tr-save')
    task = json.loads(download.value.path().read_text())
    page.click('#tr-new')
    page.fill('#tr-fields input[aria-label="Field name"]', 'product')
    page.click('#tr-apply')
    assert page.locator('#tr-labels button').inner_text() == 'product'
    page.click('#tr-start')
    assert 'four training examples' in page.inner_text('#tr-error')
    page.once('dialog', lambda dialog: dialog.accept())
    page.set_input_files('#tr-file', {
        'name': 'saved.json', 'mimeType': 'application/json', 'buffer': json.dumps(task).encode()
    })
    page.wait_for_selector('#tr-list mark')
    page.click('#tr-start')
    page.wait_for_selector('#tr-results')
    assert page.locator('#tr-scores td').count() == 4
    page.fill('#tr-query', 'I counted 17 geese near Elm Park.')
    page.click('#tr-run')
    page.wait_for_function("document.querySelector('#tr-output').textContent.startsWith('{')")
    fields = json.loads(page.inner_text('#tr-output'))
    assert fields, 'Expected at least one extracted value'
    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_trainer_result.png'))
    with page.expect_download() as download:
        page.click('#tr-download')
    assert download.value.suggested_filename == 'light-saved.func'
    cartridge = list(download.value.path().read_bytes())
    # Check the actual downloaded bytes through the public API outside the worker.
    reloaded = page.evaluate("""async ({schema, cartridge}) => {
        const {extract, configure} = await import('/dist/index.mjs')
        configure({modelBaseUrl: '/funcs/'})
        const model = await extract.create(schema, {
          tier: 'light', backend: 'wasm', cartridge: new Uint8Array(cartridge)
        })
        try { return (await model.run(document.querySelector('#tr-query').value)).fields }
        finally { model.dispose() }
    }""", {'schema': task['schema'], 'cartridge': cartridge})
    assert fields == reloaded
    page.click('#tr-breakdown summary')
    assert page.locator('#tr-by-field tr').count() == len(task['schema'])
    page.click('#tr-misses summary')
    assert page.locator('#tr-review article').count() == len(task['test'])
    page.click('#tr-usage summary')
    assert 'light-saved.func' in page.inner_text('#tr-code')
    page.click('#tr-mobile summary')
    assert 'npx funcs-mobile setup --task ~/Downloads/saved.mobile.json' in page.inner_text('#tr-mobile-command')
    assert 'saved.mobile.json' in page.inner_text('#tr-mobile-code')
    with page.expect_download() as mobile_download:
        page.click('#tr-mobile-download')
    assert mobile_download.value.suggested_filename == 'saved.mobile.json'
    mobile = json.loads(mobile_download.value.path().read_text())
    assert list(base64.b64decode(mobile.pop('cartridgeBase64'), validate=True)) == cartridge
    assert mobile == {'schema': task['schema'], 'files': {'light': 'light-saved.func'}}
    assert list(mobile['schema']) == list(task['schema'])
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.click('#tr-back')
    assert page.locator('#tr-architecture, #tr-pick, #tr-kit').count() == 0
    task['architecture'] = 'unsupported'
    page.set_input_files('#tr-file', {
        'name': 'unsupported.json', 'mimeType': 'application/json', 'buffer': json.dumps(task).encode()
    })
    page.wait_for_function("document.querySelector('#tr-error').textContent.includes('different trainer')")
    assert page.is_visible('#tr-editor')
    page.click('#tr-intent')
    page.click('#tr-load')
    page.wait_for_selector('[aria-label="Expected command"]')
    page.select_option('[aria-label="Expected command"]', label='No match')
    page.fill('[aria-label="Rejection group"]', 'Unavailable')
    with page.expect_download() as saved:
        page.click('#tr-save')
    draft = json.loads(saved.value.path().read_text())
    assert draft['kind'] == 'intent' and draft['examples'][0]['output'] is None
    assert draft['examples'][0]['group'] == 'Unavailable'
    page.click('#tr-example')
    with page.expect_download() as saved:
        page.click('#tr-save')
    task = json.loads(saved.value.path().read_text())
    page.click('#tr-start')
    page.wait_for_selector('#tr-results')
    assert '0 of 3 unsupported' in page.inner_text('#tr-advice')
    page.click('#tr-mobile summary')
    assert 'npx funcs-mobile setup --task ~/Downloads/calls.mobile.json' in page.inner_text('#tr-mobile-command')
    assert "intent(text, 'calls.mobile.json')" in page.inner_text('#tr-mobile-code')
    with page.expect_download() as mobile:
        page.click('#tr-mobile-download')
    assert mobile.value.suggested_filename == 'calls.mobile.json'
    mobile_task = json.loads(mobile.value.path().read_text())
    assert set(mobile_task) == {'commands', 'files', 'cartridgeBase64'}
    assert mobile_task['commands'] == task['commands']
    assert mobile_task['files'] == {'intent': 'intent-calls.func'}
    page.click('#tr-misses summary')
    assert page.locator('#tr-review article').count() == len(task['test'])
    page.fill('#tr-query', 'Let me see the sidebar')
    page.click('#tr-run')
    page.wait_for_function("document.querySelector('#tr-output').textContent.includes('chat')")
    with page.expect_download() as download:
        page.click('#tr-download')
    assert download.value.suggested_filename == 'intent-calls.func'
    cartridge = list(download.value.path().read_bytes())
    assert list(base64.b64decode(mobile_task['cartridgeBase64'], validate=True)) == cartridge
    matches = page.evaluate("""async ({commands, cartridge}) => {
        const {intent} = await import('/dist/index.mjs')
        const p = await intent.create(commands, {cartridge: new Uint8Array(cartridge)})
        try { return [(await p.run('Let me see the sidebar')).id, (await p.run('Unmute me')).status] }
        finally { p.dispose() }
    }""", {'commands': task['commands'], 'cartridge': cartridge})
    assert matches == ['chat', 'unknown']
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')
    page.click('#tr-back')
    page.click('.top-nav a[href="/playground"]')
    wait_for_route_ready(page, '/playground')
    assert page.is_visible('#pane-extract') and page.is_visible('#pg-show-code')


def run_desktop_docs_interactions(page, base_url: str, screenshot_dir: str | None):
    page.goto(base_url.rstrip('/') + '/docs')
    wait_for_route_ready(page, '/docs')

    assert page.locator('.docs-install > code').inner_text() == 'npm install @rosswaycaster/funcs'
    page.click('#api-list a[href="/docs/extract"]')
    page.wait_for_url('**/docs/extract')
    preview = json.loads(page.inner_text('#doc-try-result'))
    assert preview == {'status': 'resolved', 'fields': {
        'contact': 'nadia@example.com', 'budget': 250, 'dueDate': '2027-07-12'
    }}
    page.locator('#doc-tagline a[href="#extraction-models"]').click()
    page.wait_for_url('**/docs/extract#extraction-models')
    assert page.locator('#model-heading').bounding_box()['y'] > page.locator('.site-header').bounding_box()['height']
    for example, method in [('extract-once', 'extract.async('), ('extract-many', 'extract.create(')]:
        disclosure = page.locator('#extraction-models details').filter(has=page.locator('#' + example))
        disclosure.locator('summary').click()
        assert method in disclosure.locator('pre.code-block').inner_text()
        assert disclosure.locator('button[data-example-copy]').is_visible()
        disclosure.locator('summary').click()
    assert 'cartridge' not in page.locator('#doc-options-tbody th').all_inner_texts()
    assert 'cartridge' in page.locator('#model-options th').all_text_contents()
    page.click('#docs-sidebar-list a[href="/docs/cartridges"]')
    assert page.locator('#training a[href="/trainer"]').count() >= 1
    assert page.locator('#training a[href="/playground#invoice"]').count() == 1
    assert page.locator('#training a[href="/playground#booking"]').count() == 1
    comparison = page.locator('#training details').filter(has_text='LoRA')
    comparison.locator('summary').click()
    assert comparison.locator('p').is_visible()
    comparison.locator('summary').click()
    assert page.locator('#training a[href="/trainer#intent"]').inner_text() == 'Match commands'
    page.click('#train-commands summary')
    assert 'npx funcs train init calls.json --intent' in page.inner_text('#train-commands')
    assert 'commands, options()' in page.inner_text('#cli-match-code')
    page.click('#train-fields summary')
    assert 'npx funcs train init hikes.json' in page.inner_text('#train-fields')
    assert 'extract.create' in page.text_content('#cli-use-code')
    assert "cartridge: 'invoice'" in page.locator('#prebuilt-example').text_content()
    assert '@rosswaycaster/funcs/schemas' in page.locator('#prebuilt-example').text_content()
    assert 'npx funcs-mobile setup light --task ./hikes.trained' in page.text_content('#training')
    # Run the displayed modules against the same local runtime and schemas as the Playground.
    def run_example(selector, expected):
        output = page.locator(selector).evaluate('''async block => {
            const source = block.textContent
                .replace('@rosswaycaster/funcs/schemas', location.origin + '/site/data/schemas.mjs')
                .replace('@rosswaycaster/funcs', location.origin + '/dist/index.mjs')
            const capture = 'export const lines = []; const console = { log: (...args) => lines.push(args.map(String).join(" ")) };'
            const url = URL.createObjectURL(new Blob([capture, source], {type: 'text/javascript'}))
            try { return (await import(url)).lines }
            finally { URL.revokeObjectURL(url) }
        }''')
        assert output == expected, (selector, output)

    run_example('#prebuilt-example', ['INV-104 432'])
    page.click('#docs-sidebar-list a[href="/docs/memories"]')
    assert page.locator('#memory [data-example-copy]').count() == 3
    run_example('#memory-intent', ['unknown', 'resolved Duplicate Selection'])
    run_example('#memory-extract', ['null', 'Bring a dolly'])
    guide_code = page.text_content('#memory-intent')
    page.click('#memory .docs-heading a')
    page.wait_for_function("document.querySelector('#cmdk-status-pill').textContent === 'unknown'")
    assert page.text_content('#cmdk-code') == guide_code
    page.go_back()
    page.click('#memory a[href*="booking"]')
    page.wait_for_function("document.querySelector('#ext-status-pill').textContent === 'resolved'")
    assert page.locator('#ext-teach-drawer[open]').count() == 1
    assert json.loads(page.text_content('#ext-json'))['fields']['specialInstructions'] is None
    page.click('#ext-learn-run')
    page.wait_for_function("document.querySelector('#ext-json').textContent.includes('Bring a dolly')")
    assert json.loads(page.text_content('#ext-json'))['fields']['specialInstructions'] == 'Bring a dolly'
    page.go_back()
    page.click('#docs-sidebar-list a[href="/docs/mobile"]')
    assert page.locator('#mobile [data-mobile-copy]').count() == 8
    page.click('#mobile-tasks summary')
    assert 'npx funcs-mobile setup --task ./calls.trained' in page.inner_text('#mobile-tasks')
    assert "intent(text, 'calls.mobile.json')" in page.inner_text('#mobile-calls')
    page.click('#mobile-tasks summary')
    assert page.locator('#react-native pre').first.text_content().splitlines() == [
        'npm install @rosswaycaster/funcs-react-native',
        'npx funcs-mobile setup --demo',
        'npx funcs-mobile verify',
    ]
    assert 'npx --package=@rosswaycaster/funcs-react-native funcs-mobile setup --demo' in page.text_content('#kotlin')
    for platform in ['swift', 'kotlin']:
        page.locator('#' + platform + ' summary').click()
        assert page.locator('#' + platform + ' pre').first.is_visible()
        page.locator('#' + platform + ' summary').click()
    total_btns = page.locator('#docs-sidebar-list .doc-nav-btn').count()
    assert total_btns == DOC_PAGES, f'Expected {DOC_PAGES} .doc-nav-btn entries, got {total_btns}'

    if screenshot_dir:
        page.screenshot(path=str(Path(screenshot_dir) / 'desktop_docs.png'))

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

    assert page.url.endswith('/docs/intent')
    assert page.locator('link[rel="canonical"]').get_attribute('href') == 'https://funcs.com/docs/intent'
    page.click('.doc-result a[href="/docs/mobile#mobile-commands"]')
    page.wait_for_url('**/docs/mobile#mobile-commands')
    assert page.locator('#mobile-commands[open] #mobile-intent').is_visible()
    assert '@rosswaycaster/funcs-react-native' in page.inner_text('#mobile-intent')
    page.click('#docs-sidebar-list a[href="/docs/configure"]')
    page.wait_for_url('**/docs/configure')
    assert page.locator('#doc-title').inner_text() == 'configure'
    page.locator('a[href="/docs/offline"]').first.click()
    page.wait_for_url('**/docs/offline')

    # Verify #cli and #specs content (including 2-mirror HF + GitHub Releases preservation)
    page.locator('#cli details').filter(has_text='Download sources').locator('summary').click()
    cli_text = page.locator('#cli').inner_text()
    page.click('#docs-sidebar-list a[href="/docs/specs"]')
    assert page.locator('#specs-footprint-tbody tr').count() >= 4
    assert page.locator('#specs-footprint-tbody a[href="/docs/offline"]').all_text_contents() == [
        'Extraction models', 'Intent model'
    ]
    specs_text = page.locator('#specs').inner_text()
    assert '18.0 MB' not in specs_text and 'With one prebuilt' not in specs_text
    combined = f'{cli_text}\n{specs_text}'
    assert 'npx @rosswaycaster/funcs pull' in cli_text, 'Missing npx @rosswaycaster/funcs pull in #cli'
    assert 'Self-hosting & offline deployment' in cli_text
    assert 'github.com/rosswaycaster/funcs' in combined, 'Missing GitHub Releases mirror in #cli/#specs'
    assert 'huggingface.co/rosswaycaster/' in combined, 'Missing Hugging Face mirror in #cli/#specs'
    check_forbidden_terms(combined, '/docs #cli/#specs')
    assert page.evaluate('document.documentElement.scrollWidth <= window.innerWidth')


def check_cached_invoice(page, url, requests):
    # A fresh page removes in-memory engines. Only persistent browser storage
    # can satisfy the second call while the model mirror is unavailable.
    snippet = """async () => {
      const { configure, extract } = await import('/dist/index.mjs')
      const { invoice } = await import('/site/data/schemas.mjs')
      configure({ modelBaseUrl: null, mirrors: [location.origin + '/funcs/'] })
      const model = await extract.create(invoice, { cartridge: 'invoice' })
      try {
        const result = await model.run('Invoice INV-2026-104 from Northstar Paper Co. Total $432.00.')
        return result.fields
      } finally { model.dispose() }
    }"""
    page.goto(url + 'playground')
    start = len(requests)
    fields = page.evaluate(snippet)
    assert fields['invoiceNumber'] == 'INV-2026-104' and fields['total'] == 432
    for name in ['light.base.func', 'ettin.vocab.json', 'invoice.func']:
        assert any(u.endswith('/funcs/' + name) for u in requests[start:]), name
    page.reload()
    page.route('**/funcs/**', lambda route: route.abort())
    start = len(requests)
    assert page.evaluate(snippet) == fields
    assert not any('/funcs/' in u for u in requests[start:])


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
        print('site-test', url)
        assert url.startswith('http://127.0.0.1:') and url.endswith('/'), f'Unexpected server URL: {url!r}'

        # 1. HTTP security, clean routes & exact MIME checks
        verify_http_security_and_assets(url)

        with sync_playwright() as pw:
            browser = pw.chromium.launch(executable_path=CHROME, headless=True)
            try:
                public_routes = check_static_pages(browser, url)
                # 2. Multi-viewport baseline verification across all pages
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
                                elif width == 390 and route in ('/trainer', '/docs'):
                                    page.screenshot(path=str(Path(screenshot_dir) / f'mobile_{route[1:]}_390.png'))
                                elif width == 320 and route == '/':
                                    page.screenshot(path=str(Path(screenshot_dir) / 'mobile_home_320.png'))

                            if route == '/':
                                assert page.locator('.scores tbody tr:visible').count() == 8
                                assert page.locator('.scores .with-cartridge th').all_text_contents() == [
                                    'Funcs Light + Cartridge', 'Funcs Standard + Cartridge', 'Funcs Pro + Cartridge'
                                ]
                            if route == '/docs':
                                assert page.locator('#docs-index input').count() == 0
                                toggle = page.locator('#docs-toggle')
                                links = page.locator('#docs-sidebar-list .doc-nav-btn:visible')
                                if width <= 820:
                                    assert links.count() == 0
                                    toggle.click()
                                    assert toggle.get_attribute('aria-expanded') == 'true'
                                assert links.count() == DOC_PAGES
                                assert page.locator('#docs-sidebar-list [aria-current="page"]').inner_text() == 'Getting started'
                                if width <= 820:
                                    toggle.click()
                                    assert links.count() == 0
                            if route == '/':
                                page.evaluate('document.fonts.ready')
                                anchor = '#benchmarks'
                                page.locator('a[href="#benchmarks"]').click()
                                page.wait_for_url('**/' + anchor)
                                gap = page.locator(anchor).evaluate('''target =>
                                    target.getBoundingClientRect().top -
                                    document.querySelector('.site-header').getBoundingClientRect().bottom
                                ''')
                                assert -3 <= gap <= -1, f'{anchor} divider offset was {gap}px at width {width}'
                            if width <= 390 and route == '/trainer':
                                page.click('#tr-load')
                                page.wait_for_selector('#tr-list mark')
                                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                                assert page.locator('#runtime-pill').get_attribute('data-wasm') == 'lazy'
                                page.click('#tr-edit')
                                assert page.locator('#tr-dialog').evaluate('el => el.scrollWidth <= el.clientWidth')
                                page.click('#tr-close')
                            if width == 390 and route == '/playground':
                                page.locator('#pg-mobile').select_option('invoice')
                                page.locator('#ext-fields').get_by_text('RCP-8812').wait_for()
                                assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')
                                page.locator('#pg-mobile').select_option('notes')
                                page.locator('#ext-input').fill('Large note ' * 500 + '250 USD')
                                assert page.locator('#ext-input').evaluate('el => el.clientHeight < el.scrollHeight')
                                assert page.locator('#ext-spans').evaluate(
                                    "el => el.scrollHeight === document.getElementById('ext-input').scrollHeight"
                                )
                            assert not errors, f'Browser errors on {route} at {width}x{height}: {errors}'
                        finally:
                            ctx.close()
                    print(f'site-test {width}x{height} baseline OK ({len(ROUTES)} views, 0 errors, 0 overflow, lazy WASM)')

                # 3. Exhaustive link & fragment audit
                audit_links_and_fragments(browser, url, public_routes)
                print('site-test link & fragment audit OK')

                # 4. End-to-end interactive demo assertions (1280x900)
                ctx = browser.new_context(viewport={'width': 1280, 'height': 900})
                page = ctx.new_page()
                page.set_default_timeout(30000)
                errors, requested_urls = attach_network_and_error_guards(page, url)
                try:
                    run_desktop_landing_interactions(page, url, screenshot_dir, requested_urls)
                    run_desktop_playground_interactions(page, url, screenshot_dir)
                    run_trainer(page, screenshot_dir)
                    run_desktop_docs_interactions(page, url, screenshot_dir)
                    check_cached_invoice(page, url, requested_urls)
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

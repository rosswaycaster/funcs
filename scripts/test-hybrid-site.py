"""Exercise the experimental browser Trainer with staged Reader models.

uv run --offline --python 3.12 --with playwright python -B scripts/test-hybrid-site.py http://127.0.0.1:4328
Add --kit to reload the downloaded runtime ZIP instead of the site's modules.
Add --cli-root . or a preview package directory for a bidirectional CLI check.
"""
import argparse
import io
import json
import subprocess
import tempfile
from pathlib import Path
from urllib.parse import urlsplit
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

CHROME = Path('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
ROOT = Path(__file__).resolve().parents[1]
PREVIEW_URL = 'http://127.0.0.1:4328'
TIERS = {'light': '19.3', 'standard': '23.1', 'pro': '30.3'}


def check_page(page, url):
    assert page.url == url + '/trainer'
    assert page.locator('#tr-architecture').count() == 1, (
        'Expected the experimental Trainer. Use the local preview server URL.'
    )
    assert page.title() == 'Trainer — funcs'
    assert page.inner_text('h1') == 'Train a cartridge'
    assert page.is_visible('#pane-train')
    assert not page.locator('nextjs-portal, vite-error-overlay, #webpack-dev-server-client-overlay').count()
    assert page.evaluate('document.documentElement.scrollWidth <= innerWidth')


def download(page, selector):
    with page.expect_download() as event:
        page.click(selector)
    file = event.value
    return file.suggested_filename, file.path().read_bytes()


def sample(page, selector, path):
    if path:
        page.locator(selector).screenshot(path=path)


def import_task(page, data):
    page.set_input_files('#tr-file', {
        'name': 'birding.json', 'mimeType': 'application/json', 'buffer': json.dumps(data).encode()
    })
    page.locator('#tr-editor').wait_for()
    page.wait_for_function("document.querySelector('#tr-task-name').textContent === 'Your examples'")


def train(page):
    page.click('#tr-start')
    page.wait_for_selector('#tr-results:visible, #tr-error:not(:empty)', timeout=120000)
    assert not page.inner_text('#tr-error'), page.inner_text('#tr-error')
    assert page.is_visible('#tr-unseen-heading')
    assert page.is_visible('#tr-unseen-help')
    assert page.is_visible('#tr-new-field-heading')
    assert page.is_hidden('#tr-mobile')
    assert page.locator('#tr-scores td').count() == 6


def new_runtime(browser, url, filename, data, tier, task, query, archive):
    # Reload in a clean browser context. Serve the downloaded .func at the
    # exact URL shown in the snippet. With --kit only serve the zipped runtime.
    ctx = browser.new_context(service_workers='block')
    try:
        files = ZipFile(io.BytesIO(archive)) if archive else None
        def serve(route):
            req = route.request.url
            path = urlsplit(req).path.lstrip('/')
            if req == url + '/':
                route.fulfill(body='<title>Hybrid replay</title>', content_type='text/html')
            elif req == url + '/' + filename:
                route.fulfill(body=data, content_type='application/octet-stream')
            elif not req.startswith(url + '/'):
                route.abort()
            elif not files:
                route.continue_()
            elif path in files.namelist():
                mime = 'text/javascript' if path.endswith('.mjs') else 'application/octet-stream'
                route.fulfill(body=files.read(path), content_type=mime)
            else:
                route.fulfill(status=404)
        ctx.route('**/*', serve)
        page = ctx.new_page()
        page.goto(url + '/')
        return page.evaluate("""async ({schema, tier, file, inputs}) => {
            const {extract} = await import('/dist/index.mjs')
            const model = await extract.create(schema, {tier, cartridge: '/' + file})
            try {
              const fields = []
              for (const text of inputs) fields.push((await model.run(text)).fields)
              return fields
            } finally {
              await model.dispose()
            }
        }""", {'schema': task['schema'], 'tier': tier, 'file': filename,
               'inputs': [query] + [row['input'] for row in task['test']]})
    finally:
        ctx.close()


def verify_scores(task, predicted, table, summary):
    # Score the downloaded cartridge independently, including the subset
    # whose target values never appeared anywhere in a training input.
    def norm(value):
        return value.strip().lower() if value is not None else None
    inputs = [' '.join(r['input'].lower().split()) for r in task['examples']]
    def check_cells(cells, hits, returned, expected, unseen_hits, unseen):
        for cell, top, total in zip(cells, [hits, hits, unseen_hits], [returned, expected, unseen], strict=True):
            if total:
                assert abs(float(cell.split('%')[0]) - 100*top/total) <= .051, cells
            else:
                assert cell == '—'
        if expected:
            assert cells[1].endswith(f'{hits}/{expected}')
        if unseen:
            assert cells[2].endswith(f'{unseen_hits}/{unseen}')

    counts = []
    for row, key in zip(table, task['schema'], strict=True):
        hits = returned = expected = unseen_hits = unseen = 0
        for r, answer in zip(task['test'], predicted, strict=True):
            want = norm(r['output'].get(key))
            got = norm(answer.get(key))
            returned += got is not None
            if want is not None:
                expected += 1
                hits += want == got
                if not any(' '.join(want.split()) in text for text in inputs):
                    unseen += 1
                    unseen_hits += want == got
        assert row[0] == key
        counts.append((hits, returned, expected, unseen_hits, unseen))
        check_cells(row[1:], *counts[-1])
    check_cells(summary, *map(sum, zip(*counts)))


def cross_runtime(root, task, data, tier, query, expected):
    # Run the browser's actual file in Node. Return a separate file trained
    # from the downloaded task by the CLI for replay in the browser.
    with tempfile.TemporaryDirectory(prefix='funcs-hybrid-replay-') as work:
        directory = Path(work)
        task_file = directory / 'birding.json'
        task_file.write_text(json.dumps(task))
        (directory / 'browser.func').write_bytes(data)
        assets = ROOT / 'assets'
        subprocess.run(['node', root / 'bin/funcs.mjs', 'train', task_file, '--tier', tier,
                        '--model-dir', assets, '--json'], check=True, capture_output=True)
        node = """import {configure,extract} from './dist/index.mjs'
import {readFileSync} from 'node:fs'
const [dir,assets,tier,query] = process.argv.slice(1)
const task = JSON.parse(readFileSync(dir + '/birding.json'))
configure({modelDir: assets})
const model = await extract.create(task.schema,{tier,cartridge:readFileSync(dir+'/browser.func')})
const fields = []
for(const input of [query,...task.test.map(r=>r.input)]) fields.push((await model.run(input)).fields)
model.dispose()
console.log(JSON.stringify(fields))"""
        results = subprocess.check_output(['node', '--input-type=module', '-e', node, directory, assets,
                                           tier, query], cwd=root)
        assert json.loads(results) == expected
        return (directory / 'birding.trained' / (tier + '-birding.func')).read_bytes()


def run(browser, url, out, kit, cli_root):
    page = browser.new_page(viewport={'width': 1240, 'height': 946}, accept_downloads=True)
    # Keep dev mode's file watcher from refreshing mid-fit.
    page.route('**/__dev/reload', lambda route: route.fulfill(status=204))
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type in ('error', 'warning') else None)
    page.on('response', lambda r: errors.append(r.url) if r.status >= 400 else None)
    page.goto(url + '/trainer')
    check_page(page, url)
    assert page.is_visible('#tr-welcome')
    page.click('#tr-load')
    assert page.input_value('#tr-architecture') == 'classic'
    page.select_option('#tr-architecture', 'hybrid')
    assert '16' in page.inner_text('#tr-examples')
    saved = json.loads(download(page, '#tr-save')[1])
    assert saved['architecture'] == 'hybrid' and saved['schema']['count']['type'] == 'string'
    assert len(saved['examples']) == 16
    # Check that switching architectures cannot replace an edited demo.
    page.fill('#tr-text', 'Edited text')
    page.select_option('#tr-architecture', 'reader')
    page.select_option('#tr-architecture', 'hybrid')
    assert page.input_value('#tr-text') == 'Edited text'
    page.reload()
    bad = json.loads(json.dumps(saved))
    bad['schema']['count'] = 'number'
    bad['examples'][0]['output']['count'] = 4
    import_task(page, bad)
    page.click('#tr-start')
    assert 'string' in page.inner_text('#tr-error')
    page.click('#tr-edit')
    page.locator('#tr-fields select').first.select_option('string')
    page.click('#tr-apply')
    fixed = json.loads(download(page, '#tr-save')[1])
    assert fixed == saved
    page.reload()
    import_task(page, saved)
    assert page.input_value('#tr-architecture') == 'hybrid'
    assert page.locator('#tr-list button').count() == 16
    page.click('#tr-start')
    page.click('#tr-cancel')
    assert page.is_enabled('#tr-start') and page.is_visible('#tr-start')
    page.reload()
    page.click('#tr-load')
    page.select_option('#tr-architecture', 'hybrid')
    for tier, size in TIERS.items():
        page.select_option('#tr-tier', tier)
        assert size in page.inner_text('#tr-tier option:checked')
        check_page(page, url)
        if out:
            sample(page, '#pane-train', out / f'{tier}-editor.png')
        train(page)
        assert tier.title() + ' Hybrid' in page.inner_text('#tr-title')
        assert 'recurring' in page.inner_text('#tr-summary')
        page.wait_for_function("document.querySelector('#tr-output').textContent.startsWith('{')")
        query = page.input_value('#tr-query')
        answer = json.loads(page.inner_text('#tr-output'))
        assert answer, 'Demo returned no fields'
        check_page(page, url)
        table = page.locator('#tr-by-field tr').evaluate_all(
            'rows => rows.map(r => Array.from(r.cells, c => c.innerText))')
        if out:
            sample(page, '#pane-train', out / f'{tier}-results.png')
        if tier == 'light':
            for width in [390, 320]:
                page.set_viewport_size({'width': width, 'height': 844})
                check_page(page, url)
                if out:
                    page.evaluate("window.scrollTo({top: 0, behavior: 'instant'})")
                    page.screenshot(path=out / f'mobile-{width}.png', full_page=True)
            page.set_viewport_size({'width': 1240, 'height': 946})
        filename, data = download(page, '#tr-download')
        assert filename == tier + '-birding.func' and data.startswith(b'FHY1')
        page.click('#tr-usage summary')
        assert filename in page.inner_text('#tr-code') and '/dist/index.mjs' in page.inner_text('#tr-code')
        assert page.get_attribute('#tr-kit', 'href') == '/assets/reader-v1/' + tier + '/runtime.zip'
        archive = download(page, '#tr-kit')[1] if kit else None
        fields = new_runtime(browser, url, filename, data, tier, saved, query, archive)
        assert fields[0] == answer
        if cli_root:
            cli = cross_runtime(cli_root.resolve(), saved, data, tier, query, fields)
            assert new_runtime(browser, url, filename, cli, tier, saved, query, archive) == fields
            print(f'{tier} · CLI ↔ browser predictions match · identical bytes: {cli == data}', flush=True)
        summary = page.locator('#tr-scores tr').last.locator('td').all_inner_texts()
        verify_scores(saved, fields[1:], table, summary)
        print(f'{tier} · {len(data)} bytes · {answer} · field scores and reloaded predictions match', flush=True)
        page.click('#tr-back')
    page.select_option('#tr-architecture', 'classic')
    assert page.inner_text('#tr-examples') == 'Training · 7'
    # Import a task with terminal punctuation, string counts, and no new
    # validation values. A zero denominator must not look like 0% recall.
    freeform = json.loads(download(page, '#tr-save')[1])
    freeform['architecture'] = 'hybrid'
    freeform['schema']['count'] = 'string'
    for row in freeform['examples']:
        if 'count' in row['output']:
            row['output']['count'] = str(row['output']['count'])
    # "jays" was part of "blue jays". The place uses different case and spacing.
    first = freeform['examples'][0]
    first['input'] = first['input'].replace('Willow Farm', 'Willow   Farm')
    first['output']['site'] = 'Willow   Farm'
    freeform['test'] = [{'input': 'I saw 4 jays at WILLOW FARM.',
                         'output': {'count': '4', 'species': 'jays', 'site': 'WILLOW FARM'}}]
    import_task(page, freeform)
    page.select_option('#tr-tier', 'light')
    train(page)
    assert 'model alone' in page.inner_text('#tr-summary')
    assert page.locator('#tr-scores tr').last.locator('td').last.inner_text() == '—'
    assert page.locator('#tr-by-field td:last-child').all_inner_texts() == ['—'] * 3
    page.fill('#tr-query', 'Spotted 9 ducks at Fern Creek.')
    page.click('#tr-run')
    page.wait_for_function("document.querySelector('#tr-output').textContent.startsWith('{')")
    assert json.loads(page.inner_text('#tr-output'))
    page.click('#tr-back')
    page.select_option('#tr-architecture', 'reader')
    page.click('#tr-start')
    page.wait_for_selector('#tr-results', timeout=120000)
    assert page.is_hidden('#tr-unseen-heading') and page.is_hidden('#tr-unseen-help')
    assert page.locator('#tr-scores td').count() == 4
    assert 'Light Reader' in page.inner_text('#tr-title')
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('url', nargs='?', default=PREVIEW_URL, help='Trainer preview origin (default: %(default)s)')
    parser.add_argument('--kit', action='store_true')
    parser.add_argument('--cli-root', type=Path)
    parser.add_argument('--screenshots', type=Path)
    args = parser.parse_args()
    if args.screenshots:
        args.screenshots.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        launch = {'executable_path': str(CHROME)} if CHROME.exists() else {}
        chrome = pw.chromium.launch(headless=True, **launch)
        try:
            run(chrome, args.url.rstrip('/'), args.screenshots, args.kit, args.cli_root)
        finally:
            chrome.close()

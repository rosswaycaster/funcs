"""Run the actual Compact selector, label 16 drafts and replay each downloaded kit.

uv run --offline --python 3.12 --with playwright python -B scripts/test-compact-site.py http://127.0.0.1:4328
Requires the experimental Trainer, built CLI, staged Compact assets and runtime ZIPs.
"""
import argparse
import io
import json
import subprocess
import tempfile
from pathlib import Path
from runpy import run_path
from zipfile import ZipFile

from playwright.sync_api import sync_playwright

# Reuse the isolated ZIP replay and independent scoring checks from Hybrid.
helpers = run_path(str(Path(__file__).with_name('test-hybrid-site.py')))
ROOT = helpers['ROOT']
check_page = helpers['check_page']
download = helpers['download']
import_task = helpers['import_task']
TIERS = ('light', 'standard', 'pro')
DESKTOP = {'width': 1240, 'height': 946}


def select_cli(root, pool, tier):
    with tempfile.TemporaryDirectory(prefix='funcs-compact-selector-') as directory:
        path = Path(directory) / 'pool.json'
        path.write_text(json.dumps(pool))
        subprocess.run(['node', root / 'bin/funcs.mjs', 'train', 'select', path, '--tier', tier,
                        '--model-dir', ROOT / 'assets', '--count', '16'],
                       check=True, stdout=subprocess.DEVNULL)
        return json.loads((path.parent / 'pool.selected.json').read_text())


def select(page, url, out, root, tier, pool):
    page.reload()
    import_task(page, dict(architecture='compact', schema=pool['schema'], examples=[], test=pool['test']))
    page.click('#tr-pick')
    page.select_option('#tr-select-tier', tier)
    inputs = pool['inputs']
    page.fill('#tr-pool', '\n'.join(inputs[:15]))
    page.click('#tr-choose')
    assert 'at least 16' in page.inner_text('#tr-selection-error')
    # The browser must filter duplicates and held-out rows before selection.
    page.fill('#tr-pool', '\n'.join(inputs + [inputs[0].upper(), pool['test'][0]['input']]))
    assert page.inner_text('#tr-pool-size').startswith(f'{len(inputs)} new messages · 2 duplicates')
    assert page.input_value('#tr-count') == '16'
    assert not page.inner_text('#tr-selection-error')
    check_page(page, url)
    page.screenshot(path=out / f'site-{tier}-selector.png')
    if tier == 'light':
        page.set_viewport_size({'width': 390, 'height': 844})
        check_page(page, url)
        assert page.locator('#tr-select-dialog').evaluate('el => el.scrollWidth <= el.clientWidth')
        page.screenshot(path=out / 'site-mobile-selector.png')
        page.set_viewport_size(DESKTOP)
    page.click('#tr-choose')
    page.wait_for_selector('#tr-select-dialog:not([open]), #tr-selection-error:not(:empty)',
                           state='attached', timeout=120000)
    assert not page.inner_text('#tr-selection-error'), page.inner_text('#tr-selection-error')
    assert page.input_value('#tr-tier') == tier
    assert page.input_value('#tr-architecture') == 'compact'
    assert page.locator('#tr-list button[data-draft]').count() == 16
    draft = json.loads(download(page, '#tr-save')[1])
    assert draft == select_cli(root, pool, tier), 'CLI and browser chose different drafts'
    assert len(set(row['input'] for row in draft['examples'])) == 16
    assert all(row['output'] is None for row in draft['examples'])
    assert draft['test'] == pool['test']
    page.click('#tr-start')
    assert 'Review' in page.inner_text('#tr-error')
    return draft


def label(page, url, out, tier, draft, labels):
    highlighted = False
    for i, row in enumerate(draft['examples']):
        text = row['input']
        assert page.input_value('#tr-text') == text
        assert page.inner_text('#tr-remaining').startswith(str(16 - i) + ' ')
        expected = labels[text]
        for key, value in expected.items():
            field = page.get_by_label('Expected ' + key, exact=True)
            if not highlighted:
                page.locator('#tr-text').evaluate('''(el, value) => {
                    const start = el.value.indexOf(value)
                    el.focus()
                    el.setSelectionRange(start, start + value.length)
                }''', value)
                page.locator('#tr-labels button').filter(has_text=key).click()
                assert field.input_value() == value
                # A partially labeled draft must stay pending in the exported task.
                pending = json.loads(download(page, '#tr-save')[1])
                partial = pending['examples'][i]
                assert partial['output'] is None and partial['draft'] == {key: value}
                a, b = partial['spans'][key]
                assert text[a:b] == value
                if tier == 'light':
                    page.reload()
                    import_task(page, pending)
                    page.click('#tr-start')
                    assert 'Review' in page.inner_text('#tr-error')
                    assert page.input_value('#tr-text') == text and field.input_value() == value
                highlighted = True
            else:
                field.fill(value)
        if not expected:
            assert page.inner_text('#tr-confirm') == 'Confirm no fields'
        if i == 1:
            check_page(page, url)
            page.locator('#pane-train').screenshot(path=out / f'site-{tier}-drafts.png')
        page.click('#tr-confirm')
    assert highlighted and page.is_hidden('#tr-review-draft')
    assert not page.locator('#tr-list button[data-draft]').count()
    task = json.loads(download(page, '#tr-save')[1])
    for row, original in zip(task['examples'], draft['examples'], strict=True):
        assert row['input'] == original['input'] and row['output'] == labels[original['input']]
    return task


def train_and_replay(browser, page, url, out, root, tier, task):
    helpers['train'](page)
    assert tier.title() + ' Compact' in page.inner_text('#tr-title')
    assert 'Trained on 16 examples.' in page.inner_text('#tr-summary')
    query = '7 × blue herons at Silver Lake'
    page.fill('#tr-query', query)
    page.click('#tr-run')
    page.wait_for_function("document.querySelector('#tr-output').textContent.startsWith('{')")
    answer = json.loads(page.inner_text('#tr-output'))
    assert answer, 'No fields returned for the demo query'
    check_page(page, url)
    page.locator('#pane-train').screenshot(path=out / f'site-{tier}-results.png')
    if tier == 'light':
        for width in (390, 320):
            page.set_viewport_size({'width': width, 'height': 844})
            check_page(page, url)
            page.evaluate("window.scrollTo({top: 0, behavior: 'instant'})")
            page.screenshot(path=out / f'site-mobile-{width}.png', full_page=True)
        page.set_viewport_size(DESKTOP)
    table = page.locator('#tr-by-field tr').evaluate_all(
        'rows => rows.map(r => Array.from(r.cells, c => c.innerText))')
    summary = page.locator('#tr-scores tr').last.locator('td').all_inner_texts()
    filename, data = download(page, '#tr-download')
    assert filename == tier + '-birding.func' and data.startswith(b'FCP1')
    page.click('#tr-usage summary')
    assert filename in page.inner_text('#tr-code') and '/dist/index.mjs' in page.inner_text('#tr-code')
    folder = 'assets/compact-v1/' + tier + '/'
    assert page.get_attribute('#tr-kit', 'href') == '/' + folder + 'runtime.zip'
    archive = download(page, '#tr-kit')[1]
    with ZipFile(io.BytesIO(archive)) as files:
        assert {'dist/index.mjs', 'assets/reader.wasm', 'assets/reader_fit.wasm',
                folder + 'model.bin', folder + 'tokenizer.json'} <= set(files.namelist())
    # Both browser replays run in clean contexts served solely from the downloaded bytes.
    fields = helpers['new_runtime'](browser, url, filename, data, tier, task, query, archive)
    assert fields[0] == answer
    helpers['verify_scores'](task, fields[1:], table, summary)
    cli = helpers['cross_runtime'](root, task, data, tier, query, fields)
    assert helpers['new_runtime'](browser, url, filename, cli, tier, task, query, archive) == fields
    assert cli == data, 'CLI and browser wrote different cartridges'
    print(f'{tier} · 16 drafts match · {len(data)} bytes · CLI ↔ browser predictions match · UI scores verified'
          f' · identical bytes: {cli == data} · {answer}', flush=True)


def run(browser, url, out, root, tiers):
    page = browser.new_page(viewport=DESKTOP, accept_downloads=True)
    page.route('**/__dev/reload', lambda route: route.fulfill(status=204))
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type in ('error', 'warning') else None)
    page.on('response', lambda r: errors.append(r.url) if r.status >= 400 else None)
    page.goto(url + '/trainer')
    check_page(page, url)
    page.click('#tr-load')
    page.select_option('#tr-architecture', 'compact')
    sample = json.loads(download(page, '#tr-save')[1])
    assert len(sample['examples']) == 16 and sample['test']
    labels = {row['input']: row['output'] for row in sample['examples']}
    # More candidates than labels. The selector only gets the input strings.
    for n, bird, site in [('9', 'puffins', 'Wren Cliffs'), ('17', 'terns', 'Salt Point'),
                          ('25', 'gray cranes', 'Downs Field'), ('3', 'cardinals', 'Aspen Grove'),
                          ('2', 'white doves', 'Cherry Lane'), ('1', 'eagle', 'Cold Springs')]:
        labels[f'{n} × {bird} at {site}'] = {'species': bird, 'site': site, 'count': n}
    pool = dict(schema=sample['schema'], inputs=list(labels), test=sample['test'])
    for tier in tiers:
        draft = select(page, url, out, root, tier, pool)
        task = label(page, url, out, tier, draft, labels)
        train_and_replay(browser, page, url, out, root, tier, task)
        assert not errors, errors
    # With no test labels, Compact must keep all 16 examples and hide the metrics.
    page.reload()
    del sample['test']
    import_task(page, sample)
    assert page.inner_text('#tr-test') == 'Test · 0'
    page.click('#tr-start')
    page.wait_for_selector('#tr-results:visible, #tr-error:not(:empty)', timeout=120000)
    assert not page.inner_text('#tr-error'), page.inner_text('#tr-error')
    assert 'Trained on 16 examples.' in page.inner_text('#tr-summary')
    assert page.is_hidden('#tr-evaluation')
    assert not errors, errors
    page.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('url', nargs='?', default=helpers['PREVIEW_URL'], help='Trainer preview origin (default: %(default)s)')
    parser.add_argument('--screenshots', type=Path, default=ROOT / '.local-models/compact')
    parser.add_argument('--cli-root', type=Path, default=ROOT)
    parser.add_argument('--tier', choices=TIERS)
    args = parser.parse_args()
    args.screenshots.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as pw:
        chrome = helpers['CHROME']
        launch = {'executable_path': str(chrome)} if chrome.exists() else {}
        browser = pw.chromium.launch(headless=True, **launch)
        try:
            run(browser, args.url.rstrip('/'), args.screenshots, args.cli_root.resolve(),
                [args.tier] if args.tier else TIERS)
        finally:
            browser.close()

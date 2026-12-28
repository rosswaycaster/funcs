"""Run with uv run --python 3.12 --with playwright python scripts/render-social.py."""
from hashlib import sha256
from html import escape
import json
import os
from pathlib import Path
import re

from playwright.sync_api import sync_playwright

root = Path(__file__).resolve().parents[1]
site = root / 'site'
brand = site / 'brand'
package = json.loads((root / 'package.json').read_text())['name']
command = f'npm install {package}'
alt = f'Funcs — Natural language for your app. Runs in your browser or native app. {command}'
chrome = Path('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')

# Leave the bottom 100px clear for the title that X draws over the image.
template = """<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="tokens.css">
<style>
@font-face {font-family: Flex; src: url(fonts/GoogleSansFlex-Latin.ttf); font-weight: 100 1000}
body {
  margin: 0; text-align: center; font-family: Flex, sans-serif;
  background: var(--funcs-cream); color: var(--funcs-ink);
}
body::before {
  content: ''; position: fixed; inset: 0; z-index: -1;
  background: radial-gradient(#d9d4cc 1.6px, transparent 2px) center / 29px 29px;
  mask-image: linear-gradient(90deg, black, transparent 30% 70%, black);
}
img {display: block; width: 296px; margin: 53px auto 33px}
h1 {margin: 0; font-size: 92px; line-height: .98; font-weight: 760; letter-spacing: -.055em}
em {color: var(--funcs-brick-red); font-style: normal}
p {font-size: 36px; font-weight: 500; letter-spacing: -.035em; margin: 22px 0 26px}
code {
  display: inline-block; padding: 17px 28px; border-radius: 16px;
  background: var(--funcs-ink); color: white;
  font: 600 30px/1.2 Menlo, 'DejaVu Sans Mono', monospace; letter-spacing: -.04em;
}
code span {color: #ff998d}
</style>
<img src="logo/funcs-logo.svg" alt="Funcs">
<h1>Natural language<br>for <em>your app.</em></h1>
<p>Runs in your browser or native app.</p>
<code><span>npm install</span> PACKAGE</code>
"""

with sync_playwright() as pw:
    browser = pw.chromium.launch(executable_path=os.getenv('FUNCS_CHROME_PATH') or
                                 (str(chrome) if chrome.is_file() else None))
    page = browser.new_page(viewport={'width': 1200, 'height': 630})
    page.goto((brand / 'tokens.css').as_uri())
    page.set_content(template.replace('PACKAGE', escape(package)))
    page.evaluate('document.fonts.ready')
    assert page.locator('img').evaluate('img => img.naturalWidth > 0')
    assert page.locator('code').inner_text() == command
    assert page.locator('code').evaluate('el => el.getBoundingClientRect().bottom <= 530')
    png = page.screenshot()
    browser.close()

version = sha256(png).hexdigest()[:12]
url = f'https://funcs.com/site/brand/og-image.png?v={version}'
(brand / 'og-image.png').write_bytes(png)
for name in ('index', 'playground', 'trainer', 'docs'):
    path = site / f'{name}.html'
    html = path.read_text()
    for key, value in [('image', url), ('image:alt', alt)]:
        pattern = rf'(<meta (?:property="og:{key}"|name="twitter:{key}") content=")[^"]*'
        html, n = re.subn(pattern, lambda m: m[1] + escape(value), html)
        assert n == 2, f'Expected two {key} tags in {path}'
    path.write_text(html)
print(url)

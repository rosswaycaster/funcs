"""Make one self-hostable archive per staged Reader tier for the local Trainer."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
import hashlib
import json
import subprocess
import sys

compact = sys.argv[1:] == ['compact']
model = 'Compact' if compact else 'Reader'
registry = ('import {compactModels as readers} from "./src/compact-manifest.mjs"' if compact
            else 'import {readers} from "./src/reader-manifest.mjs"')

root = Path(__file__).resolve().parents[1]
specs = json.loads(subprocess.check_output(
    ['node', '--input-type=module', '-e',
     registry + '; console.log(JSON.stringify(readers))'],
    cwd=root))
common = [*sorted((root/'dist').glob('*.mjs')), root/'LICENSE', root/'NOTICES.txt',
          root/'assets/reader.wasm', root/'assets/reader_fit.wasm']
for tier, hashes in specs.items():
    directory = root/'assets'/(model.lower() + '-v1')/tier
    files = [directory/name for name in hashes]
    for path in files:
        if hashlib.sha256(path.read_bytes()).hexdigest() != hashes[path.name]:
            raise ValueError(f'Unrecognized {model} file ' + str(path))
    archive = directory/'runtime.zip'
    with ZipFile(archive.with_suffix('.tmp'), 'w', compression=ZIP_DEFLATED, compresslevel=2) as z:
        for path in common + files:
            z.write(path, path.relative_to(root))
        z.writestr(model.upper()+'.txt', f"""Funcs {model} preview for {tier} (web and Node.js)
Serve dist/ and assets/ alongside the .func from the Trainer on localhost or HTTPS.
Import extract from /dist/index.mjs as shown in the Trainer. Keep the field order,
descriptions and types exactly as in the generated code. This kit includes the
{tier} {model} base only. It does not contain your task, labels or cartridge.
""")
    archive.with_suffix('.tmp').replace(archive)
    print(tier, archive.stat().st_size, 'bytes')

"""Unpack the real npm archive and verify training against the Light ZIPs offline.

First build both Trainer ZIPs, then pass the path of an archive from npm pack.
"""
import json
import subprocess
import sys
import tarfile
import tempfile
from pathlib import Path
from zipfile import ZipFile

ASSETS = Path(__file__).resolve().parents[1] / 'assets'


def check(package):
    with tempfile.TemporaryDirectory(prefix='funcs-kit-') as tmp:
        root = Path(tmp)
        with tarfile.open(package) as archive:
            archive.extractall(root, filter='data')
        assert not (root/'package/dist/compact-fit.mjs').exists()
        # Kits include the CLI-only training modules omitted from the npm tarball.
        # Refuse stale ZIPs that still contain removed modules or lack new ones.
        manifest = json.loads((root/'package/package.json').read_text())
        modules = {'dist/' + path.name for path in (root/'package/dist').glob('*.mjs')}
        modules.update(name[1:] for name in manifest['files'] if name.startswith('!dist/'))

        def cli(*args, reject=False):
            cmd = ['node', 'package/bin/funcs.mjs', 'train', *args]
            p = subprocess.run(cmd, cwd=root, capture_output=True, text=True)
            if reject:
                assert p.returncode and 'Checksum mismatch' in p.stderr, p.stderr
            else:
                assert not p.returncode, p.stderr
            return p.stdout

        for family, modes in [('compact', ['compact']), ('reader', ['hybrid','reader'])]:
            kit = root/family
            path = ASSETS / (family+'-v1') / 'light/runtime.zip'
            with ZipFile(path) as archive:
                actual = {name for name in archive.namelist() if name.startswith('dist/') and name.endswith('.mjs')}
                assert actual == modules, f'Rebuild {path}. Mismatched modules: {sorted(actual ^ modules)}'
                archive.extractall(kit)
            assets = ['--model-dir', kit/'assets']
            for mode in modes:
                task = mode+'.json'
                cli('init',task,'--architecture',mode)
                if mode == 'compact':
                    t = json.loads((root/task).read_text())
                    (root/'pool.json').write_text(json.dumps(dict(schema=t['schema'],
                        inputs=[row['input'] for row in t['examples']])))
                    cli('select','pool.json',*assets)
                    assert len(json.loads((root/'pool.selected.json').read_text())['examples']) == 16
                    picker = kit/'dist/compact-select.mjs'
                    picker.write_text("throw Error('unverified source ran')")
                    cli('select','pool.json','--out','again.json',*assets,reject=True)
                report = json.loads(cli(task,'--json',*assets))
                assert report['architecture'] == mode and report['models']['light']['trained']['returned']
                # Hybrid's fitting exports also live in kit copies of
                # modules whose inference exports ship in the npm package.
                names = [mode+'-fit']
                if mode == 'hybrid':
                    names.extend(['hybrid-frames', 'hybrid-probe', 'hybrid-recall'])
                for name in names:
                    module = kit/'dist'/(name+'.mjs')
                    original = module.read_bytes()
                    module.write_text("throw Error('unverified source ran')")
                    cli(task, '--out', 'rejected', *assets, reject=True)
                    assert not (root/'rejected').exists()
                    module.write_bytes(original)
                print(mode, 'packed CLI + Light kit passed, modified module rejected', flush=True)


if __name__ == '__main__':
    check(sys.argv[1])

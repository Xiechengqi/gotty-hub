#!/usr/bin/env python3
"""Verify vendor package sources against an optional GoTTY checkout."""
import base64, hashlib, json, pathlib, sys, tarfile
root = pathlib.Path(__file__).resolve().parents[1]
source = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else None
package=json.loads((root/'frontend/package.json').read_text())['dependencies']['@gotty/terminal-core'].removeprefix('file:')
tarball=root/'frontend'/package
digest='sha512-'+base64.b64encode(hashlib.sha512(tarball.read_bytes()).digest()).decode()
lock=json.loads((root/'frontend/package-lock.json').read_text())
locked=lock['packages']['node_modules/@gotty/terminal-core']['integrity']
assert locked==digest, f'package-lock integrity {locked} differs from tarball digest {digest}'
with tarfile.open(tarball) as archive:
    for member in archive.getmembers():
        if not member.isfile(): continue
        name=member.name.removeprefix('package/')
        payload=archive.extractfile(member).read()
        if source:
            assert payload == (source/'js/packages/terminal-core'/name).read_bytes(), name+' differs'
    manifest=json.load(archive.extractfile('package/font-manifest.json'))
    for font in manifest:
        assert archive.getmember('package/font-licenses/'+font['id']+'.txt')
        for asset in font['files']:
            data=archive.extractfile('package/fonts/'+asset['file']).read()
            assert len(data)==asset['bytes'] and hashlib.sha256(data).hexdigest()==asset['sha256']
print('PASS versioned terminal-core package' + (' matches GoTTY sources' if source else ' is readable'))

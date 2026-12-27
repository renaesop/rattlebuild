"""Compare the entire stored ZIP with the reference JSON. No user code runs here."""
import json
import time
from pathlib import Path
import re
from zipfile import ZipFile,ZIP_STORED

def check_archive(tab,data,demo=False):
    # Space paired JSON/ZIP downloads in the browser stress tests.
    time.sleep(.42)
    with tab.expect_download(timeout=7000) as event:
        tab.click('#archive')
    download=event.value
    assert download.suggested_filename.endswith('.zip')
    path=Path(download.path())
    names=[f['name'] for f in data['files']]
    assert all(re.fullmatch(r'm\d+\.mjs',f) for f in names)
    with ZipFile(path) as z:
        assert z.namelist()==names+['manifest.json']+(['demo.mjs']if demo else [])
        assert not z.testzip()
        assert all(i.compress_type==ZIP_STORED for i in z.infolist())
        actual=json.loads(z.read('manifest.json'))
        for f in actual['files']:
            assert 'code' not in f
            f['code']=z.read(f['name']).decode('utf-8')
        assert actual==data
    return path.read_bytes()

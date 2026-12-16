"""Refresh the static Setu metadata without downloading artwork."""
import json
from pathlib import Path
from urllib.request import urlopen
from urllib.parse import urlsplit

target = Path(__file__).resolve().parents[1] / 'content/setu/gallery.json'
url = ('https://api.lolicon.app/setu/v2?r18=0&num=20'
       '&size=small&size=regular&size=original&proxy=i.pixiv.re')
records = {}
for batch in range(2):
    try:
        with urlopen(url, timeout=12) as response:
            data = json.load(response)
        for item in data['data']:
            if item.get('r18') is not False:
                continue
            urls = item['urls']
            if not urls.get('small') or not all(urlsplit(u).scheme == 'https' and
                    urlsplit(u).hostname == 'i.pixiv.re' for u in urls.values()):
                continue
            records[item['pid']] = {k:item[k] for k in ('pid','title','author','tags','urls')}
    except (OSError, ValueError, KeyError, TypeError) as exc:
        print('Batch failed:', exc)
        break

if records:
    for item in json.loads(target.read_text('utf8')) if target.exists() else []:
        records.setdefault(item['pid'], item)
    target.write_text(json.dumps(list(records.values())[:240], ensure_ascii=False, indent=2), 'utf8')
elif not target.exists():
    raise SystemExit('No gallery index available')
else:
    print('Keeping bundled index')
print('Gallery size:', len(json.loads(target.read_text('utf8'))))

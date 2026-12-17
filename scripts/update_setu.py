"""Refresh the static Setu metadata without downloading artwork.

Use --offline to validate existing indexes without contacting the API. Two same-origin indexes are maintained:
  * gallery.json     - all-ages works (r18=0)
  * gallery-r18.json - adult works (r18=1, only explicit R18 items)

Existing records are kept and merged with new ones, then each index is capped
at LIMIT records. Each run requests only a couple of small batches so the
indexes grow gradually. The browser only reads these static files, so the site
needs no PHP or proxy at runtime.
"""
import argparse
import json
import tempfile
from http.client import HTTPException
import time
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import urlsplit
from urllib.request import urlopen

SITE_SETU = Path(__file__).resolve().parents[1] / 'content/setu'
API = ('https://api.lolicon.app/setu/v2?r18={r18}&num=20'
       '&size=small&size=regular&size=original&proxy=i.pixiv.re')
LIMIT = 1000
# Only fetch a small number of batches per run. The indexes grow gradually
# from newly fetched records while keeping earlier valid records.
SFW_BATCHES = 2
R18_BATCHES = 2
SFW_PAUSE = 2
R18_PAUSE = 5
ATTEMPTS = 3
FIELDS = ('pid', 'title', 'author', 'tags', 'urls')

# The API can return adult works with tags that sexualise minors or contain
# extreme gore. Keep those out of the bundled R18 index as a basic safeguard.
R18_BLOCKED_TAGS = (
    'r-18g', 'r18g', 'guro', 'グロ', 'gore',
    'loli', 'lolicon', 'lolita', 'ロリ', '萝莉', '蘿莉',
    'shota', 'shotacon', 'ショタ', '正太',
    '幼女', '幼児', '幼儿', '幼兒',
    '小学生', '小學生', '中学生', '中學生', '高校生', '女子高生', '男子高生',
    'ランドセル', 'underage', '未成', 'schoolgirl', 'schoolboy',
)
R18_BLOCKED_EXACT = {'jk', 'jc'}


def tags_of(item):
    return [str(tag).lower() for tag in (item.get('tags') or [])]


def valid_record(item, adult=False):
    """Return True when an API record is safe for the selected index."""
    if not isinstance(item, dict) or not all(field in item for field in FIELDS):
        return False
    if type(item['pid']) is not int or item['pid'] <= 0:
        return False
    if not isinstance(item['tags'], list) or not all(
            isinstance(value, str) for value in [item['title'], item['author'], *item['tags']]):
        return False
    # Older all-ages records omit the flag. Never accept an explicit mismatch.
    if item.get('r18', False) is not adult:
        return False
    tags = tags_of(item)
    has_r18_tag = any('r-18' in tag or 'r18' in tag for tag in tags)
    if adult:
        if not has_r18_tag:
            return False
        for tag in tags:
            if tag in R18_BLOCKED_EXACT or any(token in tag for token in R18_BLOCKED_TAGS):
                return False
    elif has_r18_tag:
        return False

    urls = item['urls']
    if not isinstance(urls, dict) or not urls.get('small') or not (
            urls.get('regular') or urls.get('original')):
        return False
    try:
        for value in urls.values():
            if not isinstance(value, str):
                return False
            parsed = urlsplit(value)
            if parsed.scheme != 'https' or parsed.netloc != 'i.pixiv.re' or not parsed.path:
                return False
    except ValueError:
        return False
    return True


def load_api(adult):
    url = API.format(r18=1 if adult else 0)
    with urlopen(url, timeout=15) as response:
        return json.load(response)


def fetch_batch(adult):
    for attempt in range(ATTEMPTS):
        try:
            data = load_api(adult)
            if not isinstance(data, dict) or data.get('error') or not isinstance(data.get('data'), list):
                raise ValueError('API error or invalid response')
            return data['data']
        except (OSError, HTTPException, ValueError) as exc:
            print(f"::warning::{'R18' if adult else 'SFW'} attempt {attempt + 1}: {exc}")
            if attempt + 1 == ATTEMPTS:
                break
            wait = 2 + attempt * 3
            if isinstance(exc, HTTPError):
                retry = (exc.headers or {}).get('Retry-After', '').strip()
                if retry.isdecimal():
                    # Skip the batch instead of retrying sooner than requested.
                    if len(retry) > 2 or int(retry) > 30:
                        break
                    wait = max(wait, int(retry))
            time.sleep(wait)
    return None


def read_index(target):
    if not target.exists():
        return None
    raw = target.read_bytes()
    try:
        rows = json.loads(raw.decode('utf-8'))
        if not isinstance(rows, list):
            raise ValueError('Expected a list')
        return rows
    except ValueError:
        # Never publish a broken backup in the Hugo page bundle.
        with tempfile.NamedTemporaryFile(prefix=target.name + '-', suffix='.bak', delete=False) as backup:
            backup.write(raw)
        print(f'::warning::Invalid {target.name}, backup: {backup.name}')
        return None


def write_index(target, rows):
    out = tempfile.NamedTemporaryFile(dir=target.parent, prefix='.' + target.name,
                                      mode='w', encoding='utf-8', newline='\n', delete=False)
    tmp = Path(out.name)
    try:
        with out:
            json.dump(rows, out, ensure_ascii=False, indent=2)
            out.write('\n')
        tmp.replace(target)
    finally:
        tmp.unlink(missing_ok=True)


def merge_index(target, adult, offline=False):
    start = time.monotonic()
    existing = read_index(target)
    old = existing or []
    records = {}
    batches = R18_BATCHES if adult else SFW_BATCHES
    pause = R18_PAUSE if adult else SFW_PAUSE
    fetched = rejected = duplicates = 0
    status = 'offline' if offline else 'ok'
    if not offline:
        for batch in range(batches):
            rows = fetch_batch(adult)
            if rows is None:
                status = 'fallback'
                break
            fetched += len(rows)
            for item in rows:
                if not valid_record(item, adult) or item.get('r18') is not adult:
                    rejected += 1
                    continue
                record = {key: item[key] for key in FIELDS}
                if adult:
                    record['r18'] = True
                if item['pid'] in records:
                    duplicates += 1
                records[item['pid']] = record
            if batch + 1 < batches:
                time.sleep(pause)

    old_ids = set()
    for item in old:
        if not valid_record(item, adult):
            rejected += 1
            continue
        pid = item['pid']
        old_ids.add(pid)
        if pid in records:
            duplicates += 1
        records.setdefault(pid, item)

    payload = list(records.values())[:LIMIT]
    changed = payload != existing
    if changed:
        write_index(target, payload)
    added = sum(item['pid'] not in old_ids for item in payload)
    if not payload:
        print(f'::warning::{target.name} has no valid records')
    print(f'{target.name}: mode={status} existing={len(old)} fetched={fetched} '
          f'rejected={rejected} duplicates={duplicates} added={added} total={len(payload)} '
          f'changed={changed} elapsed={time.monotonic() - start:.2f}s')


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--offline', action='store_true', help='Validate local indexes only')
    args = parser.parse_args()
    failed = False
    for name, adult in [('gallery.json', False), ('gallery-r18.json', True)]:
        try:
            merge_index(SITE_SETU / name, adult, args.offline)
        except (OSError, ValueError) as exc:
            print(f'::error::{name}: {exc}')
            failed = True
    if failed:
        raise SystemExit(1)


if __name__ == '__main__':
    main()

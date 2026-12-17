"""Offline regression tests for the gallery updater."""
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

from scripts import update_setu as updater


def row(pid=1, **changes):
    url = 'https://i.pixiv.re/test.jpg'
    return dict({'pid': pid, 'title': 'test', 'author': 'author', 'tags': [],
                 'urls': {'small': url, 'regular': url}}, **changes)


class IndexTests(unittest.TestCase):
    def setUp(self):
        # Keep simulated failures out of GitHub Actions annotations.
        self.enterContext(patch('builtins.print'))
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / 'index.json'
        self.api = self.enterContext(patch.object(updater, 'load_api'))
        self.sleep = self.enterContext(patch.object(updater.time, 'sleep'))
        self.enterContext(patch.object(tempfile, 'tempdir', directory.name))

    def read(self):
        return json.loads(self.path.read_text('utf8'))

    def test_offline_preserves_valid_file(self):
        raw = json.dumps([row()])
        self.path.write_text(raw, encoding='utf8')
        updater.merge_index(self.path, False, offline=True)
        self.api.assert_not_called()
        self.assertEqual(self.path.read_text('utf8'), raw)

    def test_bad_cache_backed_up(self):
        self.path.write_bytes(b'{')
        updater.merge_index(self.path, False, offline=True)
        self.assertEqual(self.read(), [])
        self.assertEqual(next(self.path.parent.glob('*.bak')).read_bytes(), b'{')

    def test_all_invalid_removed(self):
        self.path.write_text(json.dumps([None, row(r18=True), row(tags=['R-18']),
                                         row(urls={'small': 'https://i.pixiv.re/x'})]))
        self.api.return_value = {'error': 'limited', 'data': []}
        updater.merge_index(self.path, False)
        self.assertEqual(self.read(), [])
        self.assertEqual(self.api.call_count, updater.ATTEMPTS)

    def test_partial_failure_and_duplicates(self):
        self.path.write_text(json.dumps([row(), row(3)]))
        self.api.side_effect = [{'data': [None, row(2, r18=False), row(2, r18=False),
                                          row(1, r18=False, title='new')]},
                                [], OSError('offline'), {'data': None}]
        with patch.object(updater, 'LIMIT', 2):
            updater.merge_index(self.path, False)
        self.assertEqual(self.read(), [row(2), row(1, title='new')])

    def test_push_and_reserve(self):
        self.path.write_text(json.dumps([row(i) for i in range(1, 1001)]))
        self.api.side_effect = [
            {'data': [row(i, r18=False) for i in range(start, start + 20)]}
            for start in range(995, 1095, 20)
        ]
        updater.merge_index(self.path, False, reserve_dir=self.path.parent)
        reserve = json.loads((self.path.parent / 'index-reserve.json').read_text('utf8'))
        self.assertEqual([r['pid'] for r in self.read()],
                         list(range(1001, 1041)) + list(range(1, 961)))
        self.assertEqual([r['pid'] for r in reserve], list(range(1041, 1081)))

    def test_offline_api_missing_cache(self):
        self.api.side_effect = OSError('offline')
        updater.merge_index(self.path, True)
        self.assertEqual(self.read(), [])

    def test_rate_limit(self):
        self.api.side_effect = HTTPError('https://example.org', 429, 'limited',
                                         {'Retry-After': '9999'}, None)
        self.assertIsNone(updater.fetch_batch(False))
        self.sleep.assert_not_called()

    def test_invalid_fields(self):
        for value in [None, {}, row(pid=True), row(tags='bad'), row(urls=[]),
                      row(urls={'small': 'https://[', 'regular': 'x'}),
                      row(urls={'small': 'https://other.test/x', 'regular': 'https://i.pixiv.re/y'})]:
            self.assertFalse(updater.valid_record(value))

    def test_classification(self):
        self.assertFalse(updater.valid_record(row(), True))
        self.assertFalse(updater.valid_record(row(tags=['R-18'], r18=False), True))
        self.assertFalse(updater.valid_record(row(tags=['R-18G'], r18=True), True))
        self.assertTrue(updater.valid_record(row(tags=['R-18'], r18=True), True))

    def test_failure_isolated(self):
        with patch.object(updater, 'merge_index', side_effect=[OSError('disk'), None]) as merge:
            with patch('sys.argv', ['update_setu.py', '--offline']), self.assertRaises(SystemExit):
                updater.main()
            self.assertEqual(merge.call_count, 2)

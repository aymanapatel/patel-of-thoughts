"""Expand LinkedIn short URLs using their redirect or public destination link.
Run once after importing posts. Destinations are cached for future imports.
"""
import argparse
import concurrent.futures
import html.parser
import json
from pathlib import Path
import re
import urllib.error
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'src/data/linkedin'
PATTERN = re.compile(r'https?://lnkd\.in/[A-Za-z0-9_-]+')
arguments = argparse.ArgumentParser()
arguments.add_argument('--capture', type=Path, help='Saved feed capture with original link-preview destinations')
args = arguments.parse_args()
captured_posts = json.loads(args.capture.read_text())['posts'] if args.capture else []

class DestinationFound(Exception):
    pass

class ShortLinkRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        host = urllib.parse.urlparse(newurl).hostname or ''
        if host not in ('lnkd.in', 'www.linkedin.com', 'linkedin.com'):
            raise DestinationFound(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)

class DestinationParser(html.parser.HTMLParser):
    def __init__(self):
        super().__init__()
        self.destination = None
    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == 'a' and attrs.get('data-tracking-control-name') == 'external_url_click':
            self.destination = attrs.get('href')

posts = json.loads((DATA / 'posts.json').read_text())
cache_path = DATA / 'link-destinations.json'
cache = json.loads(cache_path.read_text()) if cache_path.exists() else {}
urls = sorted(set(PATTERN.findall(json.dumps(posts))))

def resolve(url):
    if url in cache:
        return url, cache[url], None
    try:
        opener = urllib.request.build_opener(ShortLinkRedirects())
        req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
        with opener.open(req, timeout=25) as response:
            parser = DestinationParser()
            parser.feed(response.read(500_000).decode('utf-8', errors='replace'))
            destination = parser.destination
            if not destination and not PATTERN.match(response.geturl()):
                destination = response.geturl()
            if destination and destination.startswith(('https://', 'http://')):
                return url, destination, None
            return url, None, 'No destination exposed by LinkedIn'
    except DestinationFound as found:
        return url, str(found), None
    except Exception as error:
        return url, None, str(error)

failures = []
recovered = []
with concurrent.futures.ThreadPoolExecutor(max_workers=6) as pool:
    for url, destination, error in pool.map(resolve, urls):
        if not destination:
            previews = {link['url'] for post in captured_posts if url in post['text']
                        for link in post['links'] if '/learning/certificates/' in link['url']}
            if len(previews) == 1:
                destination = previews.pop()
                recovered.append(url)
        if destination:
            cache[url] = destination
        else:
            failures.append({'url': url, 'error': error})
cache_path.write_text(json.dumps(dict(sorted(cache.items())), ensure_ascii=False, indent=2) + '\n')

def replace(value):
    if isinstance(value, str):
        return PATTERN.sub(lambda match: cache.get(match[0], match[0]), value)
    if isinstance(value, list):
        return [replace(item) for item in value]
    if isinstance(value, dict):
        return {key: replace(item) for key, item in value.items()}
    return value

posts = replace(posts)
for post in posts:
    post.pop('reactions', None)
    unique_links = []
    for link in post['links']:
        if not any(existing['url'] == link['url'] for existing in unique_links):
            unique_links.append(link)
    post['links'] = unique_links
(DATA / 'posts.json').write_text(json.dumps(posts, ensure_ascii=False, indent=2) + '\n')
print(json.dumps({'uniqueShortLinks': len(urls), 'resolved': len(urls) - len(failures), 'recoveredFromPreview': recovered, 'failures': failures}, indent=2))

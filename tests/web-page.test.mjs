import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import { after, afterEach, before, mock, test } from 'node:test';
import { gzipSync } from 'node:zlib';

const { fetchPublic, htmlToMarkdown, isPublicAddress, MAX_BYTES } = await import('@/lib/util/web-page');
const { parseSites, isOnSites } = await import('@/lib/util/web-sites');

let server;
let visits = 0;
let answer;
before(async () => {
  server = http.createServer((req, res) => {
    visits++;
    answer(req, res);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
});
after(() => server.close());
afterEach(() => mock.restoreAll());

/** Lets the names in these tests lead to the server here. Only the test does this: the app has no way around its guard */
const { request } = http;
const openTheWeb = () =>
  mock.method(http, 'request', (url, options) =>
    request(url, { ...options, hostname: '127.0.0.1', port: server.address().port, lookup: undefined })
  );
const page =
  (text, type = 'text/html; charset=utf-8') =>
  (req, res) => {
    res.writeHead(200, { 'content-type': type });
    res.end(text);
  };

test('only addresses of the public internet', () => {
  for (const address of [
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.100',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    '::ffff:127.0.0.1',
    '64:ff9b::7f00:1',
    '2002:7f00:1::',
    '2001:0:1::',
    'nonsense'
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ['8.8.8.8', '203.150.1.1', '2606:4700::1111', '2001:4860:4860::8888'])
    assert.equal(isPublicAddress(address), true, address);
});

test('nothing in the own network is opened, whatever its address looks like', async () => {
  answer = page('secret');
  visits = 0;
  // On the port of a website, so that only the guard is in the way
  for (const url of [
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f.1/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://localhost/',
    'http://192.168.1.100/'
  ])
    await assert.rejects(fetchPublic(url), /not on the public internet/, url);
  await assert.rejects(fetchPublic(`http://127.0.0.1:${server.address().port}/`), /address is not allowed/);
  for (const url of ['file:///etc/passwd', 'ftp://example.com/', 'http://user:pw@example.com/', 'no address'])
    await assert.rejects(fetchPublic(url), /address is not allowed/, url);
  assert.equal(visits, 0);
});

test('a name that also leads into the own network is refused', async () => {
  mock.method(dns, 'lookup', (host, options, callback) =>
    callback(null, [
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.1', family: 4 }
    ])
  );
  await assert.rejects(fetchPublic('http://rebind.example/'), /not on the public internet/);
});

test('each redirect is checked, and there are not many', async () => {
  let to = 'http://127.0.0.1/';
  answer = (req, res) => res.writeHead(302, { location: to }).end();
  // Only the first request reaches the server here. The next one meets the real guard
  let first = true;
  mock.method(http, 'request', (url, options) => {
    if (!first) return request(url, options);
    first = false;
    return request(url, { ...options, hostname: '127.0.0.1', port: server.address().port, lookup: undefined });
  });
  await assert.rejects(fetchPublic('http://example.com/'), /not on the public internet/);

  mock.restoreAll();
  openTheWeb();
  visits = 0;
  to = '/again';
  await assert.rejects(fetchPublic('http://example.com/'), /redirects/);
  assert.equal(visits, 6);

  answer = (req, res) =>
    req.url === '/new' ? page('<p>here</p>')(req, res) : res.writeHead(301, { location: '/new' }).end();
  assert.deepEqual(await fetchPublic('http://example.com/old'), {
    url: 'http://example.com/new',
    type: 'text/html',
    text: '<p>here</p>'
  });
});

test('the caller can refuse an address, also one that a redirect leads to', async () => {
  openTheWeb();
  answer = (req, res) => res.writeHead(301, { location: '/private' }).end();
  const isAllowed = async url => url.pathname !== '/private';
  await assert.rejects(fetchPublic('http://example.com/', { isAllowed }), /does not want/);
});

test('a page has a size, also after unpacking, a kind and a status', async () => {
  openTheWeb();
  answer = page('x'.repeat(MAX_BYTES + 1));
  await assert.rejects(fetchPublic('http://example.com/'), /too large/);
  answer = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
    res.end(gzipSync('x'.repeat(MAX_BYTES + 1)));
  };
  await assert.rejects(fetchPublic('http://example.com/'), /too large/);
  answer = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
    res.end(gzipSync('packed'));
  };
  assert.equal((await fetchPublic('http://example.com/')).text, 'packed');
  answer = page('%PDF', 'application/pdf');
  await assert.rejects(fetchPublic('http://example.com/'), /application\/pdf/);
  answer = (req, res) => res.writeHead(403).end();
  await assert.rejects(fetchPublic('http://example.com/'), error => error.status === 403);
});

test('a page that never ends is given up', async () => {
  openTheWeb();
  answer = (req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.write('a');
  };
  await assert.rejects(fetchPublic('http://example.com/', { timeout: 200 }));
  server.closeAllConnections();
});

test('old Thai pages are read in their own letters', async () => {
  openTheWeb();
  // "ไทย" in TIS-620
  const thai = Buffer.from([0xe4, 0xb7, 0xc2]);
  answer = page(thai, 'text/html; charset=TIS-620');
  assert.equal((await fetchPublic('http://example.com/')).text, 'ไทย');
  answer = page(Buffer.concat([Buffer.from('<meta charset="windows-874">'), thai]), 'text/html');
  assert.match((await fetchPublic('http://example.com/')).text, /ไทย$/);
  answer = page('ไทย', 'text/html; charset=unheard-of');
  assert.equal((await fetchPublic('http://example.com/')).text, 'ไทย');
});

test('only the main text of a page stays', () => {
  const { title, text } = htmlToMarkdown(`<!doctype html><html><head><title>Durian &amp; co</title>
    <style>.x{}</style><script>track()</script></head><body>
    <header>Site name</header><nav><a href="/">Home</a></nav>
    <main><h1>Durian</h1><p>It is a <a href="/fruit">fruit</a> 1. of_the tree.</p><img src="x.png" alt="picture">
    <ul><li><a href="/a">Read this too</a></li><li><a href="/b">And this</a></li></ul>
    <ul><li>First fact</li><li><img src="y.png"></li></ul>
    <table><tr><th>Name</th><th>Weight</th></tr><tr><td>Monthong</td><td>3 kg</td></tr></table>${'<p>More text.</p>'.repeat(60)}</main>
    <div role="contentinfo">Contact us</div><footer>Copyright</footer></body></html>`);
  assert.equal(title, 'Durian & co');
  assert.match(text, /^# Durian\n\nIt is a fruit 1\. of_the tree\./);
  assert.match(text, /-\s+First fact/);
  assert.ok(!/^ *-\s*$/m.test(text), 'an empty item');
  assert.match(text, /\| Monthong \| 3 kg \|/);
  for (const noise of ['Site name', 'Home', 'track', 'picture', 'Read this too', 'Contact us', 'Copyright', '/fruit'])
    assert.ok(!text.includes(noise), noise);
});

test('a page without a main part gives all its text', () => {
  assert.equal(htmlToMarkdown('<body><p>Just this.</p><main></main></body>').text, 'Just this.');
});

test('sites are read however they are written', () => {
  assert.deepEqual(parseSites(' go.th, *.ac.th https://www.Example.com/page  ไทย.ไทย '), [
    'go.th',
    'ac.th',
    'example.com',
    'xn--o3cw4h.xn--o3cw4h'
  ]);
  assert.deepEqual(parseSites(''), []);
  for (const wrong of ['go .th!', 'a b"c', 'x:y:z', 'localhost OR']) assert.equal(parseSites(wrong), null, wrong);
  assert.ok(isOnSites('https://www.doa.go.th/x', ['go.th']));
  assert.ok(isOnSites('https://anything.com/', []));
  assert.ok(!isOnSites('https://logo.th/', ['go.th']));
});

test('a page that would keep the app waiting is refused', () => {
  const start = performance.now();
  for (const html of ['<p>x</p>'.repeat(100_000), `<pre>${'\n '.repeat(200_000)}x</pre>`, '<div>'.repeat(50_000)])
    assert.throws(() => htmlToMarkdown(html));
  assert.ok(performance.now() - start < 8000);
  // Scripts do not count
  assert.equal(htmlToMarkdown(`<script>${'x'.repeat(900_000)}</script><p>text</p>`).text, 'text');
});

test('a page that is one large form keeps its text', () => {
  const html =
    '<form><p>Growing durian.</p><input value="a"><select><option>b</option></select><textarea>c</textarea></form>';
  assert.equal(htmlToMarkdown(html).text, 'Growing durian.');
});

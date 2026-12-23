import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOPML, generateOPML, mergeSubscriptions, escapeXml, decodeEntities } from '../opml.js';

const SAMPLE = `<?xml version="1.0" encoding="UTF-8"?>
<opml version="2.0">
  <head><title>My subscriptions</title></head>
  <body>
    <outline text="Tech" title="Tech">
      <outline text="This Week in Tech" title="This Week in Tech" type="rss"
               xmlUrl="https://feeds.example.com/twit.xml" htmlUrl="https://twit.tv/"/>
      <outline text="Nested &amp; Deeper" title="Nested &amp; Deeper">
        <outline text='Single &quot;Quoted&quot;' xmlUrl='https://feeds.example.com/single.xml'/>
      </outline>
    </outline>
    <outline text="Security Now" type="rss" xmlUrl="https://feeds.example.com/sn.xml" htmlUrl="https://twit.tv/sn"></outline>
    <outline text="No feed here" title="Folder with nothing"/>
    <outline text="Empty folder"></outline>
  </body>
</opml>`;

test('parseOPML flattens nested outlines and keeps categories', () => {
  const feeds = parseOPML(SAMPLE);
  assert.equal(feeds.length, 3);
  assert.deepEqual(feeds.map((f) => f.xmlUrl), [
    'https://feeds.example.com/twit.xml',
    'https://feeds.example.com/single.xml',
    'https://feeds.example.com/sn.xml',
  ]);
  assert.equal(feeds[0].title, 'This Week in Tech');
  assert.equal(feeds[0].htmlUrl, 'https://twit.tv/');
  assert.equal(feeds[0].category, 'Tech');
  assert.equal(feeds[1].category, 'Tech / Nested & Deeper');
  assert.equal(feeds[1].title, 'Single "Quoted"');
  assert.equal(feeds[2].category, '');
});

test('parseOPML rejects non-OPML input', () => {
  assert.throws(() => parseOPML('hello world'), /Not an OPML/);
  assert.throws(() => parseOPML(''), /Not an OPML/);
});

test('decodeEntities handles named, decimal and hex entities', () => {
  assert.equal(decodeEntities('Fish &amp; Chips &#8212; &#x2014; &unknown;'), 'Fish & Chips — — &unknown;');
});

test('generateOPML escapes XML and groups by category', () => {
  const xml = generateOPML([
    { title: 'A & B <Show>', feedUrl: 'https://x.example/feed?a=1&b=2', link: 'https://x.example/' },
    { title: 'Grouped', feedUrl: 'https://y.example/feed', category: 'Tech & Science' },
    { title: 'No URL', feedUrl: '' },
  ], { date: new Date('2026-12-23T00:00:00Z') });
  assert.match(xml, /text="A &amp; B &lt;Show&gt;"/);
  assert.match(xml, /xmlUrl="https:\/\/x\.example\/feed\?a=1&amp;b=2"/);
  assert.match(xml, /<outline text="Tech &amp; Science"/);
  assert.doesNotMatch(xml, /No URL/);
});

test('OPML round-trip: generate then parse preserves feeds', () => {
  const subs = [
    { title: 'This Week in Tech', feedUrl: 'https://feeds.example.com/twit.xml', link: 'https://twit.tv/' },
    { title: 'Quotes "and" & <angles>', feedUrl: 'https://feeds.example.com/q.xml?x=1&y=2', link: '' },
    { title: 'Grouped Show', feedUrl: 'https://feeds.example.com/g.xml', link: 'https://g.example/', category: 'Tech' },
  ];
  const parsed = parseOPML(generateOPML(subs));
  assert.equal(parsed.length, 3);
  const byUrl = new Map(parsed.map((f) => [f.xmlUrl, f]));
  assert.equal(byUrl.get('https://feeds.example.com/twit.xml').title, 'This Week in Tech');
  assert.equal(byUrl.get('https://feeds.example.com/twit.xml').htmlUrl, 'https://twit.tv/');
  assert.equal(byUrl.get('https://feeds.example.com/q.xml?x=1&y=2').title, 'Quotes "and" & <angles>');
  assert.equal(byUrl.get('https://feeds.example.com/g.xml').category, 'Tech');
});

test('mergeSubscriptions dedupes by xmlUrl against existing and within incoming', () => {
  const existing = [{ title: 'Existing', feedUrl: 'https://feeds.example.com/a.xml' }];
  const incoming = parseOPML(`<opml><body>
    <outline text="Dupe" xmlUrl="https://feeds.example.com/a.xml"/>
    <outline text="Dupe trailing slash" xmlUrl="https://FEEDS.example.com/A.xml/"/>
    <outline text="New" xmlUrl="https://feeds.example.com/b.xml" htmlUrl="https://b.example/"/>
    <outline text="New again" xmlUrl="https://feeds.example.com/b.xml"/>
  </body></opml>`);
  const { merged, added, skipped, addedEntries } = mergeSubscriptions(existing, incoming);
  assert.equal(added, 1);
  assert.equal(skipped, 3);
  assert.equal(merged.length, 2);
  assert.equal(addedEntries[0].title, 'New');
  assert.equal(addedEntries[0].link, 'https://b.example/');
});

test('escapeXml escapes all five special characters', () => {
  assert.equal(escapeXml(`&<>"'`), '&amp;&lt;&gt;&quot;&apos;');
});

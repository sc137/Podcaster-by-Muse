// opml.js — pure OPML parse/generate/merge helpers.
// No DOM, no browser APIs: shared by the PWA (browser) and Node tests.

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
  nbsp: ' ', copy: '©', reg: '®', hellip: '…',
  mdash: '—', ndash: '–', lsquo: '‘', rsquo: '’',
  ldquo: '“', rdquo: '”',
};

export function decodeEntities(s) {
  if (typeof s !== 'string') return '';
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);/g, (m, body) => {
    if (body[0] === '#') {
      const code = body[1] === 'x' || body[1] === 'X'
        ? parseInt(body.slice(2), 16)
        : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : m;
    }
    return Object.prototype.hasOwnProperty.call(ENTITIES, body) ? ENTITIES[body] : m;
  });
}

export function escapeXml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Parse the attributes of one tag's attribute string into a lower-cased map.
function parseAttrs(attrText) {
  const attrs = {};
  const re = /([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1].toLowerCase()] = decodeEntities(m[2] ?? m[3] ?? '');
  }
  return attrs;
}

/**
 * Parse OPML text into a flat list of feed entries.
 * Nested outlines (folders/categories) are flattened; the enclosing folder
 * names are kept on `category` (joined with " / ") when present.
 * Entries without an xmlUrl are skipped. Duplicate xmlUrls within the file
 * are returned as-is; use mergeSubscriptions() to dedupe against a library.
 * Throws on input that contains no <opml> or <outline> markup at all.
 */
export function parseOPML(text) {
  if (typeof text !== 'string' || !/<\s*(opml|outline)\b/i.test(text)) {
    throw new Error('Not an OPML file: no <opml> or <outline> elements found.');
  }
  const feeds = [];
  const folderStack = []; // names of enclosing non-feed outlines
  // Tokenize outline open/close/self-closing tags.
  const tagRe = /<\s*(\/?)\s*outline\b([^>]*?)(\/?)>/gi;
  let m;
  while ((m = tagRe.exec(text)) !== null) {
    const isClose = m[1] === '/';
    const attrText = m[2] || '';
    const selfClosing = m[3] === '/' || /\/\s*$/.test(attrText);
    if (isClose) {
      folderStack.pop();
      continue;
    }
    const attrs = parseAttrs(attrText);
    const xmlUrl = (attrs.xmlurl || '').trim();
    const title = (attrs.title || attrs.text || '').trim();
    if (xmlUrl) {
      feeds.push({
        title: title || xmlUrl,
        text: (attrs.text || attrs.title || xmlUrl).trim(),
        xmlUrl,
        htmlUrl: (attrs.htmlurl || '').trim(),
        type: (attrs.type || 'rss').trim(),
        category: folderStack.filter(Boolean).join(' / '),
      });
      if (!selfClosing) folderStack.push(null); // keep stack balanced for </outline>
    } else if (!selfClosing) {
      folderStack.push(title || (attrs.text || '').trim());
    }
  }
  return feeds;
}

/**
 * Generate an OPML 2.0 document from subscriptions.
 * Each subscription: { title, feedUrl|xmlUrl, link|htmlUrl, category? }.
 * Subscriptions with a category are grouped under a folder outline.
 */
export function generateOPML(subscriptions, { title = 'Podcast subscriptions', date = new Date() } = {}) {
  const line = (s, indent) => {
    const name = s.title || s.text || s.feedUrl || s.xmlUrl || 'Untitled';
    const xmlUrl = s.feedUrl || s.xmlUrl || '';
    const htmlUrl = s.link || s.htmlUrl || '';
    const attrs = [
      `text="${escapeXml(name)}"`,
      `title="${escapeXml(name)}"`,
      'type="rss"',
      `xmlUrl="${escapeXml(xmlUrl)}"`,
    ];
    if (htmlUrl) attrs.push(`htmlUrl="${escapeXml(htmlUrl)}"`);
    return `${indent}<outline ${attrs.join(' ')}/>`;
  };

  const usable = (subscriptions || []).filter((s) => (s.feedUrl || s.xmlUrl || '').trim());
  const ungrouped = usable.filter((s) => !s.category);
  const groups = new Map();
  for (const s of usable) {
    if (!s.category) continue;
    if (!groups.has(s.category)) groups.set(s.category, []);
    groups.get(s.category).push(s);
  }

  const body = [];
  for (const s of ungrouped) body.push(line(s, '    '));
  for (const [category, subs] of groups) {
    body.push(`    <outline text="${escapeXml(category)}" title="${escapeXml(category)}">`);
    for (const s of subs) body.push(line(s, '      '));
    body.push('    </outline>');
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    '  <head>',
    `    <title>${escapeXml(title)}</title>`,
    `    <dateCreated>${escapeXml(date.toUTCString())}</dateCreated>`,
    '  </head>',
    '  <body>',
    ...body,
    '  </body>',
    '</opml>',
    '',
  ].join('\n');
}

export function normalizeFeedUrl(url) {
  return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
}

/**
 * Merge incoming OPML entries into existing subscriptions.
 * Dedupes by normalized xmlUrl/feedUrl (also within the incoming list).
 * Returns { merged, added, skipped } where added/skipped are counts and
 * `addedEntries` are the newly added subscription objects.
 */
export function mergeSubscriptions(existing, incoming) {
  const seen = new Set((existing || []).map((s) => normalizeFeedUrl(s.feedUrl || s.xmlUrl)));
  const merged = [...(existing || [])];
  const addedEntries = [];
  let skipped = 0;
  for (const entry of incoming || []) {
    const feedUrl = (entry.xmlUrl || entry.feedUrl || '').trim();
    const key = normalizeFeedUrl(feedUrl);
    if (!key || seen.has(key)) {
      skipped += 1;
      continue;
    }
    seen.add(key);
    const sub = {
      feedUrl,
      title: entry.title || entry.text || feedUrl,
      link: entry.htmlUrl || entry.link || '',
      category: entry.category || '',
      author: entry.author || '',
      image: entry.image || '',
      description: entry.description || '',
      feedId: entry.feedId ?? null,
      podcastGuid: entry.podcastGuid || '',
      itunesId: entry.itunesId ?? null,
      funding: entry.funding || null,
      addedAt: entry.addedAt || new Date().toISOString(),
    };
    merged.push(sub);
    addedEntries.push(sub);
  }
  return { merged, added: addedEntries.length, skipped, addedEntries };
}

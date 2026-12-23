// onboarding.js — pure helpers for first-run setup. No DOM access, so the
// decision logic and platform detection are unit-testable in Node.

export const DEFAULT_ONBOARDING_TOPICS = [
  'technology', 'artificial intelligence', 'cyber security', 'macOS', 'TWiT',
];

export const PRESET_TOPICS = [
  ...DEFAULT_ONBOARDING_TOPICS,
  'news', 'comedy', 'history', 'science', 'true crime',
  'sports', 'business', 'music', 'health', 'education',
];

/**
 * Decide whether first-run onboarding should appear.
 * settings: the persisted settings object (may be missing onboarded).
 * state: { subscriptions, progress, played } — arrays, Sets, or plain
 * objects (progress is a map), any of which may be missing.
 * options.rerun: user explicitly asked to run setup again (Settings).
 * Existing users (any evidence of prior use) are never forced through it.
 */
export function shouldShowOnboarding(settings = {}, state = {}, { rerun = false } = {}) {
  if (rerun) return true;
  if (settings.onboarded) return false;
  const count = (v) => {
    if (!v) return 0;
    if (typeof v.size === 'number') return v.size; // Set / Map
    if (Array.isArray(v)) return v.length;
    if (typeof v === 'object') return Object.keys(v).length;
    return 0;
  };
  const hasPriorUse = count(state.subscriptions) > 0
    || count(state.progress) > 0
    || count(state.played) > 0
    || Boolean(String(settings.piApiKey || '').trim());
  return !hasPriorUse;
}

/**
 * Detect the platform for install instructions.
 * Pass navigator.userAgent / navigator.platform / navigator.maxTouchPoints.
 * Returns 'windows' | 'android' | 'ios' | 'macos' | 'other'.
 */
export function detectPlatform(userAgent = '', platform = '', maxTouchPoints = 0) {
  const ua = String(userAgent || '');
  const plat = String(platform || '');
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || /iPhone|iPad|iPod/i.test(plat)) return 'ios';
  // iPadOS reports as Macintosh/MacIntel but has touch points.
  if ((/Macintosh/i.test(ua) || /MacIntel/i.test(plat)) && maxTouchPoints > 1) return 'ios';
  if (/Windows/i.test(ua) || /^Win/i.test(plat)) return 'windows';
  if (/Macintosh|Mac OS X/i.test(ua) || /^Mac/i.test(plat)) return 'macos';
  return 'other';
}

const INSTALL_INSTRUCTIONS = {
  windows: {
    title: 'Install on Windows',
    intro: 'Optional, but recommended: install it like a normal Windows app so it gets its own window and Start-menu icon.',
    steps: [
      'In Microsoft Edge: click the install icon in the address bar (a monitor with a down arrow), then click Install. No icon? Click ⋯ (top right) → Apps → Install this site as an app.',
      'In Google Chrome: click ⋮ (top right) → Save and share → Install page as app, then click Install.',
      'The app opens in its own window. Pin it to the taskbar or Start menu if you like.',
    ],
  },
  android: {
    title: 'Install on Android',
    intro: 'Optional, but recommended: add it to your Home screen so it opens like a normal app.',
    steps: [
      'In Chrome, tap ⋮ (top right).',
      'Tap Install app (or Add to Home screen if that is what your phone shows).',
      'Tap Install / Add to confirm. The fox icon appears on your Home screen.',
    ],
  },
  ios: {
    title: 'Install on iPhone / iPad',
    intro: 'Optional, but recommended: add it to your Home Screen so it opens like a normal app.',
    steps: [
      'In Safari, tap the Share button (square with an arrow pointing up).',
      'Scroll down and tap Add to Home Screen.',
      'Tap Add. The fox icon appears on your Home Screen.',
    ],
  },
  macos: {
    title: 'Install on Mac',
    intro: 'Optional, but recommended: add it to the Dock so it opens like a normal app.',
    steps: [
      'In Safari: click File → Add to Dock, then click Add.',
      'In Google Chrome: click ⋮ (top right) → Save and share → Install page as app, then click Install.',
      'The app opens in its own window from the Dock / Launchpad.',
    ],
  },
  other: {
    title: 'Install this app',
    intro: 'Optional, but recommended: most browsers can install this page as an app.',
    steps: [
      'Open your browser menu (⋮ or ⋯, usually top right).',
      'Look for Install app, Install this site as an app, or Add to Home screen.',
      'Confirm with Install / Add.',
    ],
  },
};

/** Install instructions for a platform key from detectPlatform(). */
export function installInstructions(platform) {
  return INSTALL_INSTRUCTIONS[platform] || INSTALL_INSTRUCTIONS.other;
}

/**
 * Normalize a topic list: trim, drop empties, dedupe case-insensitively
 * (keeping the first spelling). Order is preserved.
 */
export function normalizeTopics(topics) {
  const seen = new Set();
  const out = [];
  for (const raw of topics || []) {
    const topic = String(raw || '').trim();
    if (!topic) continue;
    const key = topic.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(topic);
  }
  return out;
}

/** Split free-text topic entry on commas/newlines into normalized topics. */
export function parseTopicInput(text) {
  return normalizeTopics(String(text || '').split(/[,\n]/));
}

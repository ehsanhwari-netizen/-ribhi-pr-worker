'use strict';

/**
 * Shared rules that match PR.SOCIAL service metadata with the real target URL.
 * Used by both the standalone worker.js and the RIBHI server so a Like task is
 * never accepted when the provider actually returned a Follow/profile link.
 */

const ACTION_ALIASES = {
  like: 'like',
  likes: 'like',
  like_post: 'like',
  post_like: 'like',
  instagram_like: 'like',
  'إعجاب': 'like',
  'إعجابات': 'like',
  follow: 'follow',
  follower: 'follow',
  followers: 'follow',
  follow_user: 'follow',
  instagram_follow: 'follow',
  'متابعة': 'follow',
  'متابعين': 'follow',
};

function platformOf(service) {
  return String(service && (service.platform || service.network || '')).trim().toLowerCase();
}

function actionOf(service) {
  const raw = String(
    service && (service.action || service.type || service.task_type || service.service_type) || ''
  ).trim().toLowerCase();

  if (raw) {
    if (ACTION_ALIASES[raw]) return ACTION_ALIASES[raw];
    if (raw.includes('like') || raw.includes('إعجاب')) return 'like';
    if (raw.includes('follow') || raw.includes('متابع')) return 'follow';
    return raw.replace(/^instagram[_-]/, '');
  }

  const name = String(service && service.name || '').toLowerCase();
  if (name.includes('like') || name.includes('إعجاب')) return 'like';
  if (name.includes('follow') || name.includes('متابع')) return 'follow';
  return '';
}

function isInstagram(platform) {
  return platform === 'instagram' || platform === 'insta' || platform.includes('instagram');
}

const RESERVED_INSTAGRAM_SEGMENTS = new Set([
  'p', 'reel', 'reels', 'tv', 'explore', 'accounts', 'stories', 'direct',
  'about', 'legal', 'terms', 'privacy', 'developer', 'developers',
]);

/**
 * Classify an Instagram target URL:
 *   'post'    -> https://www.instagram.com/p/<id>/ (or /reel/, /reels/, /tv/)
 *   'profile' -> https://www.instagram.com/<username>/
 *   'other'   -> another host or path
 *   'invalid' -> missing / malformed / non-http(s)
 */
function classifyTargetUrl(urlString) {
  let url;
  try {
    url = new URL(String(urlString || '').trim());
  } catch {
    return 'invalid';
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'invalid';

  const host = url.hostname.toLowerCase().replace(/^www\./, '').replace(/^m\./, '');
  if (host !== 'instagram.com' && host !== 'instagr.am') return 'other';

  const parts = url.pathname.split('/').filter(Boolean);
  if (!parts.length) return 'other';

  const first = parts[0].toLowerCase();
  if (first === 'p' || first === 'reel' || first === 'reels' || first === 'tv') {
    return parts.length >= 2 && /^[A-Za-z0-9_-]+$/.test(parts[1]) ? 'post' : 'invalid';
  }
  if (
    parts.length === 1 &&
    !RESERVED_INSTAGRAM_SEGMENTS.has(first) &&
    /^[A-Za-z0-9_.]{1,30}$/.test(parts[0])
  ) {
    return 'profile';
  }
  return 'other';
}

/**
 * Validate that an order returned by PR.SOCIAL actually matches the service
 * that was requested. Only Instagram Like services require a post URL; Follow
 * services are left untouched so existing Follow tasks keep working.
 */
function validateOrderTarget(service, order) {
  const platform = platformOf(service);
  const action = actionOf(service);
  const serviceId = Number(service && service.service_id);
  const orderServiceId = Number(order && order.service_id);

  if (
    Number.isInteger(orderServiceId) && orderServiceId > 0 &&
    Number.isInteger(serviceId) && serviceId > 0 &&
    orderServiceId !== serviceId
  ) {
    return { ok: false, reason: 'order_service_mismatch', url_kind: 'unknown' };
  }

  const urlKind = classifyTargetUrl(order && order.url);

  if (isInstagram(platform) && action === 'like' && urlKind !== 'post') {
    return { ok: false, reason: 'like_order_not_post_url', url_kind: urlKind };
  }

  return { ok: true, reason: null, url_kind: urlKind };
}

function findService(services, { platform, action } = {}) {
  const list = Array.isArray(services) ? services : [];
  const wantedPlatform = String(platform || '').trim().toLowerCase();
  const wantedAction = String(action || '').trim().toLowerCase();
  return list.find(
    (service) => platformOf(service) === wantedPlatform && actionOf(service) === wantedAction
  ) || null;
}

module.exports = {
  platformOf,
  actionOf,
  isInstagram,
  classifyTargetUrl,
  validateOrderTarget,
  findService,
};

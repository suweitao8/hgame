const prefix = 'webasset:library:v1:';

// Only navigation preferences. The library also works with storage disabled.
export function recall(key, fallback = '') {
  try {
    return localStorage.getItem(prefix + key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function remember(key, value) {
  try {
    if (value) localStorage.setItem(prefix + key, value);
    else localStorage.removeItem(prefix + key);
  } catch {
    // Storage may be blocked or full.
  }
}

export function workspaceFor(hash, views) {
  const target = hash || recall('workspace');
  return views.has(target) ? target : 'characters';
}

'use strict';
// Shared local storage-identity contract used by both the desktop local server
// (desktop/local-server.cjs) and the provisioning engine (desktop/provision/library.cjs).
// Snapshots only binding identities and known non-secret vars, never executable paths,
// arbitrary variables, or remote Cloudflare bindings.

const IDENTITY_FIELDS = Object.freeze({
  d1_databases: Object.freeze(['binding', 'database_name', 'database_id', 'preview_database_id', 'migrations_table']),
  r2_buckets: Object.freeze(['binding', 'bucket_name', 'preview_bucket_name', 'jurisdiction']),
  kv_namespaces: Object.freeze(['binding', 'id', 'preview_id']),
});

const LIBRARY_VAR_KEYS = Object.freeze(['ALLOWED_GITHUB_LOGINS', 'PUBLIC_URL', 'DEV_LOGIN']);

const defaultError = (message) => new Error(message || 'Library storage identity is unavailable.');

function selectIdentities(config, runtimeConfig, { onError = defaultError, remoteMessage } = {}) {
  const result = {};
  for (const [type, fields] of Object.entries(IDENTITY_FIELDS)) {
    const required = runtimeConfig[type] || [];
    const entries = config[type];
    if (!Array.isArray(required) || !Array.isArray(entries)) throw onError();
    result[type] = required.map((target) => {
      if (!target || typeof target.binding !== 'string') throw onError();
      const matches = entries.filter((entry) => entry && entry.binding === target.binding);
      if (matches.length !== 1) throw onError();
      const item = matches[0];
      if (item.remote === true || target.remote === true) {
        throw onError(remoteMessage || 'This project uses remote Cloudflare storage.');
      }
      const selected = {};
      for (const key of fields) {
        if (item[key] === undefined) continue;
        if (typeof item[key] !== 'string' || !item[key].trim()) throw onError();
        selected[key] = item[key];
      }
      // Wrangler falls back to the binding name for local storage when an ID or bucket name
      // is omitted; preserve that omission instead of adopting a new runtime's default identity.
      return selected;
    });
  }
  return result;
}

/**
 * Selects known non-secret library vars. `nonString` explicitly chooses policy:
 * - 'reject' (strict, local-server.cjs): throws `onError()` when a known var is present and not a string.
 * - 'drop' (provision/library.cjs): silently omits non-string values.
 */
function selectLibraryVars(config, { nonString = 'reject', onError = defaultError } = {}) {
  if (nonString !== 'reject' && nonString !== 'drop') {
    throw new Error(`Invalid nonString policy: ${nonString}`);
  }
  const vars = {};
  for (const key of LIBRARY_VAR_KEYS) {
    const value = config.vars && config.vars[key];
    if (value === undefined) continue;
    if (typeof value !== 'string') {
      if (nonString === 'reject') throw onError();
      continue;
    }
    vars[key] = value;
  }
  return vars;
}

/** Overlay selected storage identities and library vars onto a Worker config in place. */
function applyStorageIdentity(targetConfig, { identities, vars }) {
  for (const [type, entries] of Object.entries(identities)) {
    const byBinding = new Map(entries.map((item) => [item.binding, item]));
    targetConfig[type] = (targetConfig[type] || []).map((item) => {
      const updated = { ...item };
      for (const field of IDENTITY_FIELDS[type]) delete updated[field];
      return { ...updated, ...byBinding.get(item.binding) };
    });
  }
  targetConfig.vars = { ...(targetConfig.vars || {}), ...vars };
  return targetConfig;
}

module.exports = {
  IDENTITY_FIELDS,
  LIBRARY_VAR_KEYS,
  selectIdentities,
  selectLibraryVars,
  applyStorageIdentity,
};

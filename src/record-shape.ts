import type { MoziaRecord, MoziaRecordReceipt } from './types.js';

/**
 * Record shapes as Mozia Core 1.1.2 sends them, made consistent at the decode boundary.
 * The rules are the shared SDK response contract (SDK-0), so every Mozia SDK hands an app
 * the same values for the same body.
 */

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Whether a write returned the record or only a receipt.
 *
 * A create or update whose result the caller may not read -- a write-only collaborator, a
 * write-only inbox, a key without `records.read` -- answers with a receipt carrying no
 * `data`. Only the boolean `false` marks a receipt; a readable record has no `readable` key.
 */
export function isReadable(record: MoziaRecord | MoziaRecordReceipt): record is MoziaRecord {
  return record.readable !== false;
}

/**
 * A JSON map that Core may have encoded as a list.
 *
 * Core cannot tell `{}` from `[]`, or `{"0": …, "1": …}` from a list, so a map whose keys are
 * exactly 0..n-1 -- or one emptied by `field_access` hiding every field -- arrives as a list.
 * An empty list becomes an empty map and a non-empty one is keyed by index, so no value is
 * lost. Only the container is converted: values inside it are the app's own and pass through.
 */
export function asObject(value: unknown): Record<string, unknown> {
  if (isPlainObject(value)) return { ...value };
  if (Array.isArray(value)) {
    const out: Record<string, unknown> = {};
    value.forEach((item, index) => {
      out[String(index)] = item;
    });
    return out;
  }
  return {};
}

/** The ACL's maps, each of which Core sends as `[]` when it is empty. Id lists stay lists. */
function normalizeAcl(value: unknown): unknown {
  if (value == null) return value;
  const acl = asObject(value);
  for (const side of ['read', 'write']) {
    if (acl[side] != null) acl[side] = asObject(acl[side]);
  }
  if (acl.field_access != null) {
    const fieldAccess = asObject(acl.field_access);
    for (const rule of ['hidden_fields', 'readonly_fields']) {
      if (fieldAccess[rule] == null) continue;
      const byPrincipal = asObject(fieldAccess[rule]);
      for (const principal of Object.keys(byPrincipal)) {
        if (byPrincipal[principal] != null) byPrincipal[principal] = asObject(byPrincipal[principal]);
      }
      fieldAccess[rule] = byPrincipal;
    }
    acl.field_access = fieldAccess;
  }
  return acl;
}

function normalizeIncludedEntry(entry: unknown): unknown {
  return isPlainObject(entry) ? { ...entry, data: asObject(entry.data) } : entry;
}

/**
 * `included` is keyed by relation field name. A `one` relation is an entry or null; a
 * `many` relation is a list of entries, which is a real list and is kept as one.
 */
function normalizeIncluded(value: unknown): unknown {
  if (value == null) return value;
  const included = asObject(value);
  for (const field of Object.keys(included)) {
    const related = included[field];
    included[field] = Array.isArray(related)
      ? related.map(normalizeIncludedEntry)
      : normalizeIncludedEntry(related);
  }
  return included;
}

/**
 * The timestamps are typed as strings. Core writes always set them, but a row imported or
 * restored outside the API can carry null, so null becomes '' -- the value realtime records
 * already use when a timestamp is missing.
 */
function withTimestamps(value: Record<string, unknown>): Record<string, unknown> {
  return { ...value, created_at: value.created_at ?? '', updated_at: value.updated_at ?? '' };
}

/** One record or receipt from a REST body. A receipt keeps its fields: no `data` is invented for it. */
export function normalizeRecord<T>(value: T): T {
  if (!isPlainObject(value)) return value;
  if (value.readable === false) return withTimestamps(value) as T;
  const record: Record<string, unknown> = { ...withTimestamps(value), data: asObject(value.data) };
  if ('acl' in value) record.acl = normalizeAcl(value.acl);
  if ('included' in value) record.included = normalizeIncluded(value.included);
  return record as T;
}

/** A `{success, data: record}` body. */
export function normalizeRecordResponse<T>(res: T): T {
  if (!isPlainObject(res)) return res;
  return { ...res, data: normalizeRecord(res.data) } as T;
}

/** A `{success, data: [record, …], meta}` body. The page itself is a real list. */
export function normalizeRecordPage<T>(res: T): T {
  if (!isPlainObject(res) || !Array.isArray(res.data)) return res;
  return { ...res, data: res.data.map((record) => normalizeRecord(record)) } as T;
}

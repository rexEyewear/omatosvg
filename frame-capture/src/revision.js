// Capture revision: a fingerprint of what was captured, not of when it was exported.
// Inputs: scan ID, print calibration, and per view either the accepted photo
// (image hash, capture time, user decisions) or the skip. Export time, attempt
// counters and rejected retakes are not inputs, so they cannot change it.
import { sha256 } from './sha256.js';

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}

export function revisionContent(scan, viewKeys) {
  const p = scan.print || {};
  const views = {};
  for (const k of viewKeys) {
    const r = scan.views[k];
    if (r?.status === 'accepted') views[k] = { status: 'accepted', imageSha256: r.imageSha256, capturedAt: r.capturedAt, decisions: r.decisions || [] };
    else if (r?.status === 'unverified') views[k] = { status: 'unverified', imageSha256: r.imageSha256, capturedAt: r.capturedAt, reasons: r.reasons.map(x => x.code) };
    else if (r?.status === 'missing') views[k] = { status: 'missing', reason: r.reason };
  }
  return { v: 1, scanId: scan.id, print: { mode: p.mode ?? 'printout', status: p.status ?? null, measuredMm: p.measuredMm ?? null, correction: p.correction ?? null, verified: !!p.verified }, views };
}

export function revisionId(content) {
  return 'cr-' + sha256(canonical(content)).slice(0, 24);
}

function describe(prev, next) {
  if (!prev) return ['first revision'];
  const out = [];
  const cal = p => p.status === 'none' ? 'no printout' : `${p.measuredMm ?? 'unchecked'} mm on the 100 mm line`;
  if (canonical(prev.print) !== canonical(next.print)) out.push(`calibration changed (${cal(prev.print)} -> ${cal(next.print)})`);
  for (const k of new Set([...Object.keys(prev.views), ...Object.keys(next.views)])) {
    const a = prev.views[k], b = next.views[k];
    if (canonical(a) === canonical(b)) continue;
    if (!b) out.push(`${k} removed`);
    else if (b.status === 'missing') out.push(`${k} skipped`);
    else if (b.status === 'unverified') out.push(`${k} saved as unverified reference (${b.reasons.join(', ')})`);
    else if (!a || a.status === 'missing') out.push(`${k} photo accepted`);
    else if (a.imageSha256 !== b.imageSha256 || a.capturedAt !== b.capturedAt) out.push(`${k} photo replaced`);
    else out.push(`${k} decision changed`);
  }
  return out;
}

// Recompute and, only if the capture changed, record a new revision. Returns true when it changed.
export function updateRevision(scan, viewKeys, at = new Date().toISOString()) {
  const content = revisionContent(scan, viewKeys);
  const id = revisionId(content);
  if (id === scan.captureRevision) return false;
  scan.revisionHistory = scan.revisionHistory || [];
  scan.revisionHistory.push({ captureRevision: id, at, changes: describe(scan.revisionContent, content) });
  scan.captureRevision = id;
  scan.revisionContent = content;
  return true;
}

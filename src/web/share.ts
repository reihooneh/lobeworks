// Shareable URLs: a tool's inputs (only those that differ from the defaults)
// as base64url JSON in the hash. Decoding is defensive: size-capped, parsed as
// plain data, then put through the same lenient validation as everything else.
import type { Field, Inputs } from '../tools/types.js';
import { validateInputs } from '../core/validate.js';

export const MAX_SHARE = 8000;

const b64url = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0)));

export function encodeInputs(fields: Field[], values: Inputs): string {
  const diff: Record<string, unknown> = {};
  for (const f of fields) {
    const v = values[f.key];
    if (JSON.stringify(v) !== JSON.stringify(f.default)) diff[f.key] = v;
  }
  return Object.keys(diff).length ? b64url(JSON.stringify(diff)) : '';
}

export function decodeInputs(fields: Field[], token: string | null): { values: Inputs; problems: string[] } {
  if (!token) return validateInputs(fields, {}, 'lenient');
  if (token.length > MAX_SHARE || !/^[A-Za-z0-9_-]+$/.test(token)) return { ...validateInputs(fields, {}, 'lenient'), problems: ['the shared link was too long or damaged, so defaults are shown'] };
  let raw: unknown;
  try {
    raw = JSON.parse(unb64url(token));
  } catch {
    return { ...validateInputs(fields, {}, 'lenient'), problems: ['the shared link could not be read, so defaults are shown'] };
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return { ...validateInputs(fields, {}, 'lenient'), problems: ['the shared link was not a set of inputs'] };
  return validateInputs(fields, raw as Record<string, unknown>, 'lenient');
}

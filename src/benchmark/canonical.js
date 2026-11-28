import { createHash } from 'node:crypto';

export function canonicalJson(value) {
  return JSON.stringify(value, (_, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
  });
}

export const canonicalDigest = (value) => createHash('sha256').update(canonicalJson(value)).digest('hex');

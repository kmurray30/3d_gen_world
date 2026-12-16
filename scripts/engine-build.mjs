// The engine build id (§7.6): a hash of the shared sources, so two digests are only compared when the code that
// made them is the same. The client and server builds put it into the bundle as __ENGINE_BUILD__.
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

export function engineBuild(root = fileURLToPath(new URL('../src/shared', import.meta.url))) {
  const hash = createHash('sha256');
  const files = readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => relative(root, join(d.parentPath, d.name)).split('\\').join('/'))
    .sort();
  for (const f of files) {
    hash.update(f);
    hash.update('\0');
    hash.update(readFileSync(join(root, f)));
    hash.update('\0');
  }
  return hash.digest('hex').slice(0, 12);
}

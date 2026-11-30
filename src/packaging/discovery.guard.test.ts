import { describe, expect, it } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

/** Every .ts/.tsx file under `dir`, tests included. */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.tsx?$/.test(name) ? [full] : [];
  });
}
const posix = (f: string) => f.split(path.sep).join('/');

describe('Peer discovery guards (ADR 0006)', () => {
  it('only src/discovery imports the mDNS libraries', () => {
    const mdns = /(?:from\s+|require\()\s*['"](?:bonjour-service|multicast-dns)['"]/;
    const offenders = files('src')
      .map(posix)
      .filter((f) => !f.startsWith('src/discovery/') && !f.endsWith('discovery.guard.test.ts'))
      .filter((f) => mdns.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });

  it('renderers take only types from modules that reach Node (the API server, the discovery index, the follow client)', () => {
    // `../api` and `../discovery` reach node:http and the mDNS library, and `../follow` is the Slave's network client. A value import of either
    // pulls them into a browser bundle and breaks the build, which typecheck does not catch.
    // Values a renderer needs live in files with no Node imports, such as `discovery/settings`.
    const valueImport =
      /(?:import|export)\s+(?!type\b)(?:[^;'"]*?)from\s+['"](?:\.\.?\/)+(?:api|discovery|follow)(?:\/index)?['"]/;
    const renderers = ['src/operator', 'src/preferences', 'src/shuttle', 'src/output'];
    const offenders = renderers
      .flatMap(files)
      .map(posix)
      .filter((f) => valueImport.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});

import { execFile } from 'node:child_process';

/**
 * The release a Hermes checkout is on, read from its own git tags.
 *
 * `hermes --version` also asks GitHub whether there is an update, and has no option to skip that, so a slow
 * connection could hold up everything waiting for it. Hermes takes its version from this same tag. Reading it
 * here needs no network: every git transport is refused, so this can never wait on one.
 */
export function taggedVersion(checkout: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', checkout, 'describe', '--tags', '--match', 'v[0-9]*', '--exact-match', 'HEAD'], {
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME, GIT_ALLOW_PROTOCOL: 'none', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' },
      timeout: 5_000,
    }, (err, stdout) => resolve(err ? null : String(stdout).trim().match(/^v(\d+\.\d+\.\d+)$/)?.[1] ?? null));
  });
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileWithRetry, isTransientWranglerError } from './wrangler-retry.js';

test('isTransientWranglerError recognizes OAuth/network errors and ignores permanent errors', () => {
  assert.equal(
    isTransientWranglerError({
      message:
        'Your auth token has expired and could not be refreshed because the Cloudflare auth server could not be reached.',
      stderr: 'ECONNRESET',
    }),
    true
  );
  assert.equal(isTransientWranglerError({ message: 'socket hang up', code: 'ECONNRESET' }), true);
  assert.equal(
    isTransientWranglerError({ message: "Your account has exceeded D1's free tier daily row read limit [code: 7500]" }),
    false
  );
  assert.equal(isTransientWranglerError({ message: 'SQLITE_ERROR: near "FROM": syntax error' }), false);
});

test('execFileWithRetry retries transient failures with exponential backoff and succeeds', async () => {
  let calls = 0;
  const delays = [];
  const res = await execFileWithRetry('npx', ['wrangler', 'deploy'], {
    maxAttempts: 3,
    baseDelayMs: 100,
    sleepFn: async (ms) => {
      delays.push(ms);
    },
    execFn: async () => {
      calls += 1;
      if (calls < 3) {
        const err = new Error('Could not reach the Cloudflare auth server (ECONNRESET)');
        err.stderr = 'ECONNRESET';
        throw err;
      }
      return { stdout: 'Deployed', stderr: '' };
    },
  });

  assert.equal(calls, 3);
  assert.deepEqual(delays, [100, 200]);
  assert.equal(res.stdout, 'Deployed');
});

test('execFileWithRetry does not retry non-transient errors', async () => {
  let calls = 0;
  await assert.rejects(
    () =>
      execFileWithRetry('wrangler', ['d1', 'execute'], {
        maxAttempts: 3,
        baseDelayMs: 10,
        sleepFn: async () => {},
        execFn: async () => {
          calls += 1;
          throw new Error('SQLITE_ERROR: no such table');
        },
      }),
    /SQLITE_ERROR/
  );
  assert.equal(calls, 1);
});

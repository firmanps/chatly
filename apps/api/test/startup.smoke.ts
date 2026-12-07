import * as assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';

void test(
  'the production start script serves readiness after build',
  { timeout: 45000 },
  async () => {
    const database = process.env.AUTH_E2E_DATABASE_URL;
    const redis = process.env.AUTH_E2E_REDIS_URL;
    assert.ok(
      database && redis,
      'Set the isolated E2E database and Redis URLs',
    );
    const probe = createServer();
    probe.listen(0, '127.0.0.1');
    await once(probe, 'listening');
    const address = probe.address();
    assert.ok(address && typeof address === 'object');
    const { port } = address;
    await new Promise<void>((done, reject) =>
      probe.close((err) => (err ? reject(err) : done())),
    );

    const apiDir = resolve(__dirname, '..');
    const { scripts } = JSON.parse(
      readFileSync(resolve(apiDir, 'package.json'), 'utf8'),
    ) as { scripts: { start: string } };
    const [, entry] = /^node (\S+)$/.exec(scripts.start) ?? [];
    assert.ok(entry, 'Expected a Node entry point in scripts.start');
    const child = spawn(process.execPath, [entry], {
      cwd: apiDir,
      stdio: 'ignore',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        PORT: String(port),
        DATABASE_URL: database,
        REDIS_URL: redis,
        TRUST_PROXY: '',
        FRONTEND_URL: '',
        DB_POOL_MAX: '5',
        DB_POOL_IDLE_TIMEOUT: '30000',
        DB_POOL_CONNECTION_TIMEOUT: '5000',
        JWT_ACCESS_SECRET: 'isolated-startup-access-secret-at-least-32-bytes',
        JWT_REFRESH_SECRET: 'isolated-startup-refresh-secret-at-least-32-bytes',
        JWT_ACCESS_EXPIRES_IN: '15m',
        JWT_REFRESH_EXPIRES_IN: '7d',
        OTP_SECRET: 'isolated-startup-otp-secret-at-least-32-bytes',
        OTP_EXPIRES_IN: '300',
        OTP_MAX_ATTEMPTS: '5',
        OTP_RESEND_COOLDOWN: '60',
        OTP_MAX_RESENDS: '3',
        REGISTRATION_EXPIRES_IN: '900',
        RESEND_API_KEY: 're_smoke_fixture',
        MAIL_FROM: 'test@example.invalid',
        GOOGLE_CLIENT_ID: '',
        GOOGLE_CLIENT_SECRET: '',
        GOOGLE_CALLBACK_URL: '',
      },
    });
    const closed = once(child, 'close');
    try {
      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        assert.equal(child.exitCode, null, 'API exited before becoming ready');
        const response = await fetch(`http://127.0.0.1:${port}/health/ready`, {
          signal: AbortSignal.timeout(1500),
        }).catch(() => null);
        if (response?.status === 200) {
          assert.deepEqual(await response.json(), { success: true });
          return;
        }
        await delay(200);
      }
      assert.fail('API did not become ready');
    } finally {
      child.kill();
      await closed;
    }
  },
);

import { getQueueToken } from '@nestjs/bullmq';
import {
  HttpException,
  INestApplication,
  ValidationPipe,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import { Queue } from 'bullmq';
import * as cookieParser from 'cookie-parser';
import { OAuth2Client } from 'google-auth-library';
import * as assert from 'node:assert/strict';
import { Server } from 'node:http';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import {
  after,
  afterEach,
  before,
  beforeEach,
  describe,
  it,
  mock,
} from 'node:test';
import { io, type Socket } from 'socket.io-client';
import * as request from 'supertest';
import { AppModule } from '../src/app.module';
import { HttpExceptionFilter } from '../src/common/filters/http-exception.filter';
import { configureFrontendCors } from '../src/config/cors.config';
import { setupSwagger } from '../src/config/swagger.config';
import { PrismaService } from '../src/infrastructure/prisma/prisma.service';
import { RedisService } from '../src/infrastructure/redis/redis.service';
import { configureRedisSocketAdapter } from '../src/infrastructure/redis/redis-socket.adapter';
import {
  CloudinaryService,
  type CloudAsset,
} from '../src/infrastructure/storage/cloudinary.service';
import { ImageStorageService } from '../src/infrastructure/storage/image-storage.service';
import { AUTH_QUEUE } from '../src/modules/auth/auth.constants';
import { VerificationJob } from '../src/modules/auth/interfaces/verification-jobs.interface';
import { OtpService } from '../src/modules/auth/services/otp.service';
import { PasswordRecoveryService } from '../src/modules/auth/services/password-recovery.service';
import { AuthRateLimitService } from '../src/modules/auth/services/auth-rate-limit.service';
import { GoogleAuthService } from '../src/modules/auth/services/google-auth.service';
import { SessionService } from '../src/modules/auth/services/session.service';
import { ChatRateLimitService } from '../src/modules/chat/chat-rate-limit.service';
import { MessageEventsService } from '../src/modules/messages/message-events.service';
import { MessagesService } from '../src/modules/messages/messages.service';
import { EmailDeliveryService } from '../src/modules/mail/services/email-delivery.service';

void describe('Registration and local login (e2e)', () => {
  let app: INestApplication | undefined;
  let server: Server;
  let prisma: PrismaService;
  let redis: ReturnType<RedisService['getClient']>;
  let queue: Queue<VerificationJob>;
  let otpService: OtpService;
  let jwt: JwtService;
  const deliveries = new Map<string, string>();
  const storedImages = new Map<
    string,
    { bytes: Buffer; restricted: boolean }
  >();
  const resetDeliveries = new Map<string, string>();
  const accessSecret = 'chatly-test-access-secret-32-bytes-minimum';
  const otpSecret = 'registration-e2e-only';
  const refreshSecret = 'chatly-test-refresh-secret-32-bytes-minimum';
  const frontendOrigin = 'http://localhost:3000';

  type ChatAck =
    | { success: true; data?: Record<string, unknown> }
    | { success: false; code: string; message: string };

  function captureDelivery(to: string, html: string, key: string) {
    if (key.startsWith('auth/account-notice/')) {
      deliveries.set(key, html);
      return;
    }
    const otp = html.match(/\b\d{6}\b/)?.[0];
    if (!otp) throw new Error('Verification email did not contain an OTP');
    if (key.startsWith('auth/password-reset/')) resetDeliveries.set(to, otp);
    else deliveries.set(key, otp);
  }

  before(
    async () => {
      if (
        !process.env.AUTH_E2E_DATABASE_URL ||
        !process.env.AUTH_E2E_REDIS_URL
      ) {
        throw new Error(
          'Set AUTH_E2E_DATABASE_URL and AUTH_E2E_REDIS_URL to isolated test services',
        );
      }
      Object.assign(process.env, {
        NODE_ENV: 'test',
        DATABASE_URL: process.env.AUTH_E2E_DATABASE_URL,
        REDIS_URL: process.env.AUTH_E2E_REDIS_URL,
        DB_POOL_MAX: '5',
        DB_POOL_IDLE_TIMEOUT: '30000',
        DB_POOL_CONNECTION_TIMEOUT: '5000',
        OTP_SECRET: otpSecret,
        OTP_EXPIRES_IN: '300',
        OTP_MAX_ATTEMPTS: '5',
        OTP_RESEND_COOLDOWN: '60',
        OTP_MAX_RESENDS: '3',
        REGISTRATION_EXPIRES_IN: '900',
        JWT_ACCESS_SECRET: accessSecret,
        JWT_REFRESH_SECRET: refreshSecret,
        JWT_ACCESS_EXPIRES_IN: '15m',
        JWT_REFRESH_EXPIRES_IN: '7d',
        FRONTEND_URL: frontendOrigin,
        CHAT_REDIS_ADAPTER_ENABLED: 'true',
        CHAT_REDIS_CHANNEL_PREFIX: `chatly:e2e:socket:${process.pid}`,
        GOOGLE_CLIENT_ID: 'chatly-e2e.apps.googleusercontent.com',
        GOOGLE_CLIENT_SECRET: 'chatly-e2e-only',
        GOOGLE_CALLBACK_URL: 'http://localhost:4002/auth/google/callback',
      });

      const module = await Test.createTestingModule({ imports: [AppModule] })
        .overrideProvider(CloudinaryService)
        .useValue({
          upload: (asset: CloudAsset, bytes: Buffer) => {
            storedImages.set(asset.publicId, {
              bytes,
              restricted: asset.restricted,
            });
            return `https://images.example.test/${asset.publicId}.webp`;
          },
          read: (asset: CloudAsset) => {
            const image = storedImages.get(asset.publicId);
            assert.ok(image?.restricted);
            return new Response(new Uint8Array(image.bytes));
          },
          remove: (asset: CloudAsset) => {
            storedImages.delete(asset.publicId);
          },
        })
        .overrideProvider(EmailDeliveryService)
        .useValue({
          send: (to: string, _subject: string, html: string, key: string) => {
            captureDelivery(to, html, key);
          },
        })
        .compile();

      app = module.createNestApplication({ logger: false });
      app.useGlobalPipes(new ValidationPipe());
      app.useGlobalFilters(new HttpExceptionFilter());
      app.use(cookieParser());
      configureFrontendCors(app);
      setupSwagger(app);
      await configureRedisSocketAdapter(app);
      prisma = app.get(PrismaService);
      redis = app.get(RedisService).getClient();
      queue = app.get(getQueueToken(AUTH_QUEUE));
      otpService = app.get(OtpService);
      jwt = app.get(JwtService);
      await app.init();
      server = app.getHttpServer() as Server;
      await app.listen(0);
    },
    { timeout: 15000 },
  );

  beforeEach(async () => {
    // Each scenario uses the same loopback IP for its independent clients.
    const keys = ['127.0.0.1', '::ffff:127.0.0.1', '::1'].flatMap((ip) => {
      const chatIdentity = createHmac('sha256', accessSecret)
        .update(`ip:${ip}`)
        .digest('hex');
      const authIdentity = createHmac('sha256', otpSecret)
        .update(`rate:ip:${ip}`)
        .digest('hex');
      return [
        `chat:rate:connect:${chatIdentity}`,
        `auth:rate:register:ip:${authIdentity}`,
        `auth:rate:login:ip:${authIdentity}`,
      ];
    });
    await redis.del(...keys);
  });
  afterEach(() => mock.restoreAll());
  after(async () => app?.close());

  const password = 'ExamplePassword123!';
  const newEmail = () => `${randomUUID()}@example.com`;
  const login = (email: string, candidate = password) =>
    request(server).post('/auth/login').send({ email, password: candidate });
  const me = (access: string) =>
    request(server).get('/auth/me').set('Cookie', `accessToken=${access}`);
  const createDirect = (access: string, recipientId: string) =>
    request(server)
      .post('/conversations/direct')
      .set('X-CSRF-Protection', '1')
      .set('Cookie', `accessToken=${access}`)
      .send({ recipientId });
  const sendMessage = (
    access: string,
    conversationId: string,
    clientMessageId: string,
    content: string,
  ) =>
    request(server)
      .post(`/conversations/${conversationId}/messages`)
      .set('X-CSRF-Protection', '1')
      .set('Cookie', `accessToken=${access}`)
      .send({ clientMessageId, content });
  const readMessages = (
    access: string,
    conversationId: string,
    query: Record<string, string | number> = {},
  ) =>
    request(server)
      .get(`/conversations/${conversationId}/messages`)
      .set('Cookie', `accessToken=${access}`)
      .query(query);
  function connectChat(
    access?: string,
    origin = frontendOrigin,
    target = server,
  ) {
    const address = target.address();
    if (!address || typeof address === 'string') {
      throw new Error('Expected the E2E API server to listen on a TCP port');
    }
    const headers: Record<string, string> = {};
    if (access) headers.Cookie = `accessToken=${access}`;
    if (origin) headers.Origin = origin;

    const socket = io(`http://127.0.0.1:${address.port}/chat`, {
      autoConnect: false,
      forceNew: true,
      reconnection: false,
      timeout: 3000,
      transports: ['websocket'],
      extraHeaders: headers,
    });
    return new Promise<Socket>((resolve, reject) => {
      const timer = setTimeout(() => {
        socket.disconnect();
        reject(new Error('Timed out connecting to the chat namespace'));
      }, 5000);
      socket.once('connect', () => {
        clearTimeout(timer);
        resolve(socket);
      });
      socket.once('connect_error', (error) => {
        clearTimeout(timer);
        socket.disconnect();
        reject(error);
      });
      socket.connect();
    });
  }
  function chatAck(socket: Socket, event: string, payload: unknown) {
    return new Promise<ChatAck>((resolve, reject) => {
      socket
        .timeout(5000)
        .emit(event, payload, (error: Error | null, response: ChatAck) => {
          if (error) reject(error);
          else resolve(response);
        });
    });
  }
  function nextChatEvent<T = unknown>(socket: Socket, event: string) {
    return new Promise<T>((resolve, reject) => {
      const listener = (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      };
      const timer = setTimeout(() => {
        socket.off(event, listener);
        reject(new Error(`Timed out waiting for ${event}`));
      }, 5000);
      socket.once(event, listener);
    });
  }
  const refresh = (token: string) =>
    request(server)
      .post('/auth/refresh')
      .set('X-CSRF-Protection', '1')
      .set('Cookie', `refreshToken=${token}`);
  const logout = (access: string, all = false) =>
    request(server)
      .post(all ? '/auth/logout-all' : '/auth/logout')
      .set('X-CSRF-Protection', '1')
      .set('Cookie', `accessToken=${access}`);
  const verify = (registrationId: string, otp: string) =>
    request(server).post('/auth/verify-email').send({ registrationId, otp });
  const resend = (registrationId: string) =>
    request(server).post('/auth/resend-otp').send({ registrationId });
  const forgot = (email: string) =>
    request(server).post('/auth/forgot-password').send({ email });
  const reset = (
    email: string,
    code: string,
    newPassword = 'NewPassword123!',
  ) =>
    request(server)
      .post('/auth/reset-password')
      .send({ email, code, newPassword });
  const clearCooldown = (id: string) => redis.del(`auth:otp:cooldown:${id}`);
  const otpKey = (id: string) => `auth:otp:register:${id}`;

  async function deliveredOtp(
    jobId: string,
    prefix = 'auth/verification',
  ): Promise<string> {
    const key = `${prefix}/${jobId}`;
    for (let attempt = 0; attempt < 80; attempt++) {
      const otp = deliveries.get(key);
      if (otp) return otp;
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(
      `OTP not delivered to the test email provider for ${jobId}`,
    );
  }

  const newUsername = () => 'test_' + randomUUID().replaceAll('-', '');

  async function register(name = 'Nama Pengguna', username = newUsername()) {
    const email = newEmail();
    const response = await request(server)
      .post('/auth/register')
      .send({ name, username, email, password })
      .expect(201);
    const { data } = response.body as {
      data: { registrationId: string; requiresVerification: boolean };
    };
    assert.equal(data.requiresVerification, true);
    return { id: data.registrationId, email };
  }

  function readCookie(response: request.Response, name: string) {
    const cookies: unknown = response.headers['set-cookie'];
    assert.ok(Array.isArray(cookies));
    const cookie = cookies.find(
      (header: unknown): header is string =>
        typeof header === 'string' && header.startsWith(`${name}=`),
    );
    assert.ok(cookie, `Expected ${name} cookie`);
    const [pair, ...attributes] = cookie.split('; ');
    assert.ok(attributes.includes('HttpOnly'));
    assert.ok(attributes.includes('SameSite=Lax'));
    return { value: pair.slice(name.length + 1), attributes };
  }

  function responseData<T>(response: request.Response): T {
    return (response.body as { data: T }).data;
  }

  async function newSession(email: string) {
    const response = await login(email).expect(200);
    return {
      access: readCookie(response, 'accessToken').value,
      refresh: readCookie(response, 'refreshToken').value,
    };
  }

  async function verifiedAccount() {
    const account = await register();
    await verify(account.id, await deliveredOtp(account.id)).expect(200);
    return account;
  }

  async function resetCode(email: string, submittedEmail = email) {
    resetDeliveries.delete(email);
    const response = await forgot(submittedEmail).expect(202);
    for (let attempt = 0; attempt < 200; attempt++) {
      const code = resetDeliveries.get(email);
      if (code) return { code, response };
      await new Promise<void>((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('Reset code not delivered to the test provider');
  }

  void it('returns a generic response and resets a password exactly once while revoking every session', async () => {
    const { id, email } = await verifiedAccount();
    const original = await prisma.user.findUniqueOrThrow({ where: { id } });
    const first = await newSession(email);
    const second = await newSession(email);
    const submittedEmail = `  ${email.toUpperCase()}  `;
    const { code, response } = await resetCode(email, submittedEmail);
    const unknown = await forgot(newEmail()).expect(202);
    const oauthOnly = await prisma.user.create({
      data: {
        email: newEmail(),
        name: 'OAuth only',
        username: newUsername(),
        emailVerifiedAt: new Date(),
      },
    });
    const google = await forgot(oauthOnly.email).expect(202);
    assert.deepEqual(response.body, unknown.body);
    assert.deepEqual(response.body, google.body);

    const record = await prisma.passwordReset.findUniqueOrThrow({
      where: { userId: id },
    });
    assert.match(record.codeHash, /^[a-f0-9]{64}$/);
    const parallel = await Promise.all([
      reset(submittedEmail, code),
      reset(submittedEmail, code),
    ]);
    assert.deepEqual(parallel.map(({ status }) => status).sort(), [200, 400]);
    await reset(email, code).expect(400);
    await me(first.access).expect(401);
    await me(second.access).expect(401);
    await refresh(first.refresh).expect(401);
    await refresh(second.refresh).expect(401);
    await login(email).expect(401);
    await login(email, 'NewPassword123!').expect(200);
    assert.ok(original.password);
    assert.ok(app);
    await assert.rejects(
      app.get(SessionService).create(id, original.password),
      /Invalid email or password/,
    );
  });

  void it('expires codes, limits attempts across requests, and does not retry an obsolete code', async () => {
    const { id, email } = await verifiedAccount();
    const first = await resetCode(email);
    const record = await prisma.passwordReset.findUniqueOrThrow({
      where: { userId: id },
    });
    const wrong = first.code === '000000' ? '000001' : '000000';
    for (let attempt = 0; attempt < 5; attempt++)
      await reset(email, wrong).expect(400);
    await reset(email, first.code).expect(400);
    const second = await resetCode(email);
    assert.ok(app);
    resetDeliveries.delete(email);
    await app
      .get(PasswordRecoveryService)
      .sendCode(email, record.requestId, record.requestedAt.getTime());
    assert.equal(resetDeliveries.has(email), false);
    await prisma.passwordReset.update({
      where: { userId: id },
      data: { expiresAt: new Date(0) },
    });
    await reset(email, second.code).expect(400);
    const third = await resetCode(email);
    const requestLimit = await forgot(email.toUpperCase()).expect(429);
    assert.match(requestLimit.headers['retry-after'], /^\d+$/);
    assert.ok(
      Number(requestLimit.headers['retry-after']) > 0 &&
        Number(requestLimit.headers['retry-after']) <= 3600,
    );
    await reset(email, third.code).expect(200);
    for (let attempt = 0; attempt < 2; attempt++)
      await reset(email, third.code).expect(400);
    const attemptLimit = await reset(email, third.code).expect(429);
    assert.match(attemptLimit.headers['retry-after'], /^\d+$/);
    assert.ok(
      Number(attemptLimit.headers['retry-after']) > 0 &&
        Number(attemptLimit.headers['retry-after']) <= 3600,
    );
  });

  void it('reports liveness and readiness without dependency details', async () => {
    await request(server).get('/health/live').expect(200, { success: true });
    await request(server).get('/health/ready').expect(200, { success: true });
    assert.ok(app);
    mock.method(app.get(RedisService), 'ping', async () =>
      Promise.reject(new Error('secret connection URI')),
    );
    const failed = await request(server).get('/health/ready').expect(503);
    assert.doesNotMatch(failed.text, /secret connection URI/);
    await request(server).get('/health/live').expect(200);
  });

  void it('retries reset email with the same code and keeps enqueue errors generic', async () => {
    const { email } = await verifiedAccount();
    assert.ok(app);
    const provider = app.get<EmailDeliveryService>(EmailDeliveryService);
    const attempts: Array<{ html: string; key: string }> = [];
    mock.method(
      provider,
      'send',
      (to: string, _subject: string, html: string, key: string) => {
        if (to === email && key.startsWith('auth/password-reset/')) {
          attempts.push({ html, key });
          if (attempts.length === 1)
            return Promise.reject(new Error('private provider detail'));
        }
        captureDelivery(to, html, key);
        return Promise.resolve();
      },
    );

    const { code } = await resetCode(email);
    assert.equal(attempts.length, 2);
    assert.deepEqual(attempts[0], attempts[1]);
    await reset(email, code).expect(200);

    mock.method(queue, 'add', () =>
      Promise.reject(new Error('private queue credentials')),
    );
    const known = await forgot(email).expect(503);
    const unknown = await forgot(newEmail()).expect(503);
    assert.doesNotMatch(known.text + unknown.text, /private|credentials/);
  });

  void it('validates email and name length, queues OTP, then persists a verified user', async () => {
    await request(server)
      .post('/auth/register')
      .send({
        name: 'Valid Name',
        username: newUsername(),
        email: 'invalid-email',
        password,
      })
      .expect(400);
    await request(server)
      .post('/auth/register')
      .send({
        name: 'a'.repeat(51),
        username: newUsername(),
        email: newEmail(),
        password,
      })
      .expect(400);

    const { id, email } = await register('a'.repeat(50));
    assert.equal(await redis.exists(`auth:register:${id}`), 1);
    assert.equal(await prisma.user.findUnique({ where: { email } }), null);
    const otp = await deliveredOtp(id);
    assert.match((await redis.get(otpKey(id))) ?? '', /"hash":"[a-f0-9]{64}"/);
    assert.ok((await redis.ttl(otpKey(id))) > 0);
    const response = await verify(id, otp).expect(200);
    const { data } = response.body as { data: { id: string; email: string } };
    assert.equal(data.id, id);
    assert.equal(data.email, email);
    assert.equal('password' in data, false);
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.ok(user?.emailVerifiedAt instanceof Date);
    assert.equal(await argon2.verify(user.password ?? '', password), true);
    assert.equal(await redis.exists(`auth:register:${id}`), 0);
    const duplicate = await request(server)
      .post('/auth/register')
      .send({
        name: 'Another User',
        username: newUsername(),
        email: email.toUpperCase(),
        password,
      })
      .expect(201);
    const { registrationId } = (
      duplicate.body as { data: { registrationId: string } }
    ).data;
    assert.notEqual(registrationId, id);
    assert.deepEqual(duplicate.body, {
      success: true,
      message: 'Check your email to continue',
      data: { registrationId, email, requiresVerification: true },
    });
    assert.match(
      await deliveredOtp(registrationId, 'auth/account-notice'),
      /usual sign-in method/,
    );
    await resend(registrationId).expect(429);
    await verify(registrationId, '000000').expect(400);
    assert.deepEqual(
      await prisma.user.findUniqueOrThrow({ where: { email } }),
      user,
    );
  });

  void it('limits incorrect attempts and rejects expired codes and registrations', async () => {
    const { id } = await register();
    const otp = await deliveredOtp(id);
    const wrong = otp === '000000' ? '000001' : '000000';
    for (let attempt = 0; attempt < 5; attempt++) {
      await verify(id, wrong).expect(400);
    }
    assert.match((await redis.get(otpKey(id))) ?? '', /"attempts":5/);
    await verify(id, otp).expect(400);
    const { id: expiringId } = await register();
    const expiringOtp = await deliveredOtp(expiringId);
    await redis.expire(otpKey(expiringId), 0);
    await verify(expiringId, expiringOtp).expect(400);
    await redis.expire(`auth:register:${id}`, 0);
    await verify(id, otp).expect(410);
    await resend(id).expect(410);
  });

  void it('serializes concurrent resends, enforces the limit, and ignores a stale job', async () => {
    const { id } = await register();
    let previousOtp = await deliveredOtp(id);
    await resend(id).expect(429);
    await clearCooldown(id);
    const responses = await Promise.all([resend(id), resend(id)]);
    assert.deepEqual(
      responses.map((response) => response.status).sort(),
      [200, 429],
    );
    assert.equal(await otpService.createForJob(id, id, Date.now()), null);

    for (let sent = 1; sent <= 3; sent++) {
      const activeJobId = await redis.get(`auth:otp:active-job:${id}`);
      if (!activeJobId) throw new Error('Expected active OTP job');
      assert.notEqual(activeJobId, id);
      const currentOtp = await deliveredOtp(activeJobId);
      if (previousOtp !== currentOtp) await verify(id, previousOtp).expect(400);
      previousOtp = currentOtp;
      await clearCooldown(id);
      if (sent < 3) await resend(id).expect(200);
    }
    await resend(id).expect(429);
    await verify(id, previousOtp).expect(200);
  });

  void it('persists only one account when the same OTP is verified concurrently', async () => {
    const { id, email } = await register();
    const otp = await deliveredOtp(id);
    const responses = await Promise.all([verify(id, otp), verify(id, otp)]);
    assert.ok(responses.some((response) => response.status === 200));
    assert.ok(
      responses.every((response) => [200, 410].includes(response.status)),
    );
    assert.equal(await prisma.user.count({ where: { email } }), 1);
  });

  void it('allows verification to be retried after a temporary database failure', async () => {
    const { id } = await register('Simulate database rejection');
    const otp = await deliveredOtp(id);
    await prisma.$executeRaw`
      ALTER TABLE users ADD CONSTRAINT auth_e2e_reject_registration
      CHECK (name <> 'Simulate database rejection') NOT VALID
    `;
    try {
      await verify(id, otp).expect(500);
    } finally {
      await prisma.$executeRaw`
        ALTER TABLE users DROP CONSTRAINT auth_e2e_reject_registration
      `;
    }
    await verify(id, otp).expect(200);
  });

  void it('returns 503 and cleans up pending registration when the initial enqueue fails', async () => {
    let failedRegistrationId: string | undefined;
    mock.method(
      queue,
      'add',
      (_name: string, data: VerificationJob) => {
        failedRegistrationId = data.registrationId;
        return Promise.reject(new Error('test queue failure'));
      },
      { times: 1 },
    );
    const email = newEmail();
    await request(server)
      .post('/auth/register')
      .send({ name: 'Valid Name', username: newUsername(), email, password })
      .expect(503);
    assert.ok(failedRegistrationId);
    assert.equal(
      await redis.exists(`auth:register:${failedRegistrationId}`),
      0,
    );
    assert.equal(await prisma.user.findUnique({ where: { email } }), null);
    await request(server)
      .post('/auth/register')
      .send({ name: 'Valid Name', username: newUsername(), email, password })
      .expect(201);
  });

  void it('restores the previous OTP and resend state when enqueue fails', async () => {
    const { id } = await register();
    const otp = await deliveredOtp(id);
    await clearCooldown(id);
    mock.method(
      queue,
      'add',
      () => Promise.reject(new Error('test queue failure')),
      { times: 1 },
    );
    await resend(id).expect(503);
    assert.equal(await redis.get(`auth:otp:active-job:${id}`), id);
    assert.equal(await redis.exists(`auth:otp:resend-count:${id}`), 0);
    assert.equal(await redis.exists(`auth:otp:cooldown:${id}`), 0);
    await verify(id, otp).expect(200);
  });

  void it('keeps the new OTP when the worker already issued it before enqueue reported failure', async () => {
    const { id } = await register();
    await deliveredOtp(id);
    await clearCooldown(id);
    let replacement: string | null = null;
    mock.method(
      queue,
      'add',
      async (
        _name: string,
        data: VerificationJob,
        options: { jobId: string },
      ) => {
        replacement = await otpService.createForJob(
          data.registrationId,
          options.jobId,
          Date.now(),
        );
        throw new Error('test failure after job acceptance');
      },
      { times: 1 },
    );
    await resend(id).expect(503);
    assert.ok(replacement);
    assert.equal(await redis.get(`auth:otp:resend-count:${id}`), '1');
    await verify(id, replacement).expect(200);
  });

  void it('sets both login cookies and stores separate sessions with hashed refresh tokens', async () => {
    const { id, email } = await register();
    await verify(id, await deliveredOtp(id)).expect(200);

    type Claims = {
      sub: string;
      sid: string;
      type: string;
      exp: number;
      iat: number;
    };
    const sessionIds = new Set<string>();
    for (let device = 0; device < 2; device++) {
      const isProduction = device === 1;
      process.env.NODE_ENV = isProduction ? 'production' : 'test';
      const response = await Promise.resolve(
        login(` ${email.toUpperCase()} `)
          .set('Origin', frontendOrigin)
          .expect(200)
          .expect('Cache-Control', 'no-store')
          .expect('Access-Control-Allow-Origin', frontendOrigin)
          .expect('Access-Control-Allow-Credentials', 'true'),
      ).finally(() => {
        process.env.NODE_ENV = 'test';
      });
      assert.deepEqual(response.body, {
        success: true,
        message: 'Login successful',
        data: { expiresIn: 900 },
      });
      const accessCookie = readCookie(response, 'accessToken');
      const refreshCookie = readCookie(response, 'refreshToken');
      assert.ok(accessCookie.attributes.includes('Path=/'));
      assert.ok(refreshCookie.attributes.includes('Path=/auth/refresh'));
      assert.equal(accessCookie.attributes.includes('Secure'), isProduction);
      assert.equal(refreshCookie.attributes.includes('Secure'), isProduction);
      const access = jwt.verify<Claims>(accessCookie.value, {
        secret: accessSecret,
        algorithms: ['HS256'],
      });
      const refresh = jwt.verify<Claims>(refreshCookie.value, {
        secret: refreshSecret,
        algorithms: ['HS256'],
      });
      assert.throws(() =>
        jwt.verify(refreshCookie.value, { secret: accessSecret }),
      );
      assert.equal(access.type, 'access');
      assert.equal(refresh.type, 'refresh');
      assert.equal(access.sub, id);
      assert.equal(refresh.sub, id);
      assert.equal(access.sid, refresh.sid);
      assert.equal(access.exp - access.iat, 900);
      assert.equal(refresh.exp - refresh.iat, 7 * 86400);
      assert.ok(
        accessCookie.attributes.includes(
          `Expires=${new Date(access.exp * 1000).toUTCString()}`,
        ),
      );
      assert.ok(
        refreshCookie.attributes.includes(
          `Expires=${new Date(refresh.exp * 1000).toUTCString()}`,
        ),
      );

      const session = await prisma.sessions.findUniqueOrThrow({
        where: { id: refresh.sid },
      });
      assert.equal(session.userId, id);
      assert.equal(session.expiresAt.getTime(), refresh.exp * 1000);
      assert.equal(
        session.refreshTokenHash,
        createHash('sha256').update(refreshCookie.value).digest('hex'),
      );
      assert.notEqual(session.refreshTokenHash, refreshCookie.value);
      sessionIds.add(session.id);
    }
    assert.equal(sessionIds.size, 2);
  });

  void it('supports credentialed preflight only for the configured frontend origin', async () => {
    const preflight = (origin: string) =>
      request(server)
        .options('/auth/login')
        .set('Origin', origin)
        .set('Access-Control-Request-Method', 'POST')
        .set('Access-Control-Request-Headers', 'content-type');

    await preflight(frontendOrigin)
      .expect(204)
      .expect('Access-Control-Allow-Origin', frontendOrigin)
      .expect('Access-Control-Allow-Credentials', 'true');
    const denied = await preflight('https://other.example');
    assert.equal(denied.headers['access-control-allow-origin'], undefined);
  });

  void it('rejects invalid, pending, passwordless, and unverified login without creating sessions', async () => {
    const passwordHash = await argon2.hash(password);
    const verifiedEmail = newEmail();
    const passwordlessEmail = newEmail();
    const unverifiedEmail = newEmail();
    await prisma.user.createMany({
      data: [
        {
          name: 'Verified',
          username: newUsername(),
          email: verifiedEmail,
          password: passwordHash,
          emailVerifiedAt: new Date(),
        },
        {
          name: 'Passwordless',
          username: newUsername(),
          email: passwordlessEmail,
          emailVerifiedAt: new Date(),
        },
        {
          name: 'Unverified',
          username: newUsername(),
          email: unverifiedEmail,
          password: passwordHash,
        },
      ],
    });
    const pending = await register();
    const existingSessions = await prisma.sessions.count();

    await login('invalid-email').expect(400);
    await login(verifiedEmail, '').expect(400);
    const denied = await login(verifiedEmail, 'wrong password').expect(401);
    assert.equal(denied.headers['set-cookie'], undefined);
    const formLogin = await request(server)
      .post('/auth/login')
      .type('form')
      .send({ email: verifiedEmail, password })
      .expect(415);
    assert.equal(formLogin.headers['set-cookie'], undefined);
    await login(unverifiedEmail, 'wrong password').expect(401);
    await login(newEmail()).expect(401);
    await login(passwordlessEmail).expect(401);
    await login(pending.email).expect(401);
    await login(unverifiedEmail).expect(403);
    assert.equal(await prisma.sessions.count(), existingSessions);
  });

  void it('returns a safe profile only for an active access session', async () => {
    const { id, email } = await verifiedAccount();
    const { access, refresh: refreshToken } = await newSession(email);
    await request(server).get('/auth/me').expect(401);
    await me(refreshToken).expect(401);
    const response = await me(access)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const { data } = response.body as { data: Record<string, unknown> };
    assert.equal(data.id, id);
    assert.equal(data.email, email);
    assert.deepEqual(Object.keys(data).sort(), [
      'avatar',
      'createdAt',
      'email',
      'emailVerifiedAt',
      'id',
      'name',
      'username',
    ]);

    const { sid } = jwt.verify<{ sid: string }>(access, {
      secret: accessSecret,
    });
    const expired = jwt.sign(
      { sub: id, sid, type: 'access', exp: Math.floor(Date.now() / 1000) - 1 },
      { secret: accessSecret },
    );
    await me(expired).expect(401);
  });

  void it('protects user routes and limits profile writes to the authenticated user', async () => {
    const owner = await verifiedAccount();
    const searchTerm = randomUUID().replace(/-/g, '').slice(0, 8);
    const other = await register(`User${searchTerm}`, `${searchTerm}_peer`);
    await verify(other.id, await deliveredOtp(other.id)).expect(200);
    const { access } = await newSession(owner.email);
    const cookie = `accessToken=${access}`;
    const updatedName = `User${searchTerm} Owner`;

    await request(server).get('/users/search?q=nama').expect(401);
    await request(server).get(`/users/${other.id}`).expect(401);
    await request(server)
      .patch('/users/me')
      .set('Cookie', cookie)
      .send({ name: 'Updated Name' })
      .expect(403);

    const updated = await request(server)
      .patch('/users/me')
      .set('Cookie', cookie)
      .set('X-CSRF-Protection', '1')
      .send({
        name: `  ${updatedName}  `,
        username: `${searchTerm.toUpperCase()}_OWNER`,
      })
      .expect(200)
      .expect('Cache-Control', 'no-store');
    const profile = updated.body as {
      data: Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(profile.data).sort(), [
      'avatar',
      'id',
      'name',
      'username',
    ]);
    assert.equal(profile.data.id, owner.id);
    assert.equal(profile.data.name, updatedName);
    assert.equal(profile.data.username, `${searchTerm}_owner`);
    await request(server)
      .patch('/users/me')
      .set('Cookie', cookie)
      .set('X-CSRF-Protection', '1')
      .send({ username: `${searchTerm.toUpperCase()}_PEER` })
      .expect(409);

    await request(server)
      .patch('/users/me')
      .set('Cookie', cookie)
      .set('X-CSRF-Protection', '1')
      .send({ name: 'Forbidden Change', email: 'other@example.com' })
      .expect(400);

    const search = await request(server)
      .get('/users/search')
      .query({ q: `@${searchTerm.toUpperCase()}_` })
      .set('Cookie', cookie)
      .expect(200);
    const searchData = search.body as {
      data: { items: Array<Record<string, unknown>> };
    };
    assert.deepEqual(
      searchData.data.items.map((item) => item.id),
      [other.id],
    );
    assert.deepEqual(Object.keys(searchData.data.items[0]).sort(), [
      'avatar',
      'id',
      'name',
      'username',
    ]);

    const publicProfile = await request(server)
      .get(`/users/${other.id}`)
      .set('Cookie', cookie)
      .expect(200);
    const publicData = publicProfile.body as { data: Record<string, unknown> };
    assert.deepEqual(Object.keys(publicData.data).sort(), [
      'avatar',
      'id',
      'name',
      'username',
    ]);
  });

  void it('requires usernames, rejects competing registrations, and pages literal username prefixes', async () => {
    const stem = 'u' + randomUUID().slice(0, 8);
    const shared = stem + '_one';
    await request(server)
      .post('/auth/register')
      .send({ name: 'Same name', email: newEmail(), password })
      .expect(400);
    const [first, competing] = await Promise.all([
      register('Same name', shared.toUpperCase()),
      register('Same name', shared),
    ]);
    await verify(first.id, await deliveredOtp(first.id)).expect(200);
    await verify(competing.id, await deliveredOtp(competing.id)).expect(409);
    await request(server)
      .post('/auth/register')
      .send({
        name: 'Same name',
        username: shared,
        email: newEmail(),
        password,
      })
      .expect(409);

    const handle = stem + '_two';
    const visible = await prisma.user.create({
      data: {
        name: 'Same name',
        username: handle,
        email: newEmail(),
        emailVerifiedAt: new Date(),
      },
    });
    await prisma.user.createMany({
      data: [
        {
          name: stem,
          username: stem + 'xtwo',
          email: newEmail(),
          emailVerifiedAt: new Date(),
        },
        {
          name: 'Same name',
          username: stem + '_unverified',
          email: newEmail(),
        },
        {
          name: stem,
          username: 'other_' + stem,
          email: newEmail(),
          emailVerifiedAt: new Date(),
        },
      ],
    });
    const viewer = await verifiedAccount();
    const { access } = await newSession(viewer.email);
    const search = (cursor?: string) =>
      request(server)
        .get('/users/search')
        .set('Cookie', `accessToken=${access}`)
        .query({
          q: stem.toUpperCase() + '_',
          limit: 1,
          ...(cursor && { cursor }),
        })
        .expect(200);
    type UsernamePage = {
      data: { items: { username: string }[]; nextCursor: string | null };
    };
    const page = ((await search()).body as UsernamePage).data;
    assert.equal(page.items[0]?.username, shared);
    assert.ok(page.nextCursor);
    const next = ((await search(page.nextCursor)).body as UsernamePage).data;
    assert.deepEqual(next.items, [
      { id: visible.id, name: 'Same name', username: handle, avatar: null },
    ]);
    assert.equal(next.nextCursor, null);
  });

  void it('creates one direct pair concurrently and enforces conversation membership', async () => {
    const first = await verifiedAccount();
    const second = await verifiedAccount();
    const third = await verifiedAccount();
    const outsider = await verifiedAccount();
    const firstSession = await newSession(first.email);
    const secondSession = await newSession(second.email);
    const thirdSession = await newSession(third.email);
    const outsiderSession = await newSession(outsider.email);

    await request(server).get('/conversations').expect(401);
    await createDirect(firstSession.access, first.id).expect(400);
    await createDirect(firstSession.access, randomUUID()).expect(404);
    await request(server)
      .post('/conversations/direct')
      .set('Cookie', `accessToken=${firstSession.access}`)
      .send({ recipientId: second.id })
      .expect(403);

    const concurrent = await Promise.all([
      createDirect(firstSession.access, second.id),
      createDirect(secondSession.access, first.id),
    ]);
    assert.ok(
      concurrent.every(({ status }) => status === 200 || status === 201),
    );
    const conversationIds = concurrent.map(
      ({ body }) => (body as { data: { id: string } }).data.id,
    );
    assert.equal(conversationIds[0], conversationIds[1]);
    assert.equal(
      concurrent.filter(
        ({ body }) => (body as { data: { created: boolean } }).data.created,
      ).length,
      1,
    );

    const firstConversation = await prisma.conversation.findUniqueOrThrow({
      where: {
        directKey: [first.id.toLowerCase(), second.id.toLowerCase()]
          .sort()
          .join(':'),
      },
      include: { members: true },
    });
    assert.equal(firstConversation.members.length, 2);

    const thirdConversation = await Promise.all([
      createDirect(firstSession.access, third.id),
      createDirect(thirdSession.access, first.id),
    ]);
    assert.equal(
      (thirdConversation[0].body as { data: { id: string } }).data.id,
      (thirdConversation[1].body as { data: { id: string } }).data.id,
    );

    const firstList = await request(server)
      .get('/conversations')
      .set('Cookie', `accessToken=${firstSession.access}`)
      .expect(200);
    const firstListData = firstList.body as {
      data: {
        items: Array<{ id: string; participants: Array<{ id: string }> }>;
      };
    };
    assert.equal(firstListData.data.items.length, 2);
    assert.ok(
      firstListData.data.items.every(
        ({ participants }) =>
          participants.length === 1 && participants[0].id !== first.id,
      ),
    );

    await request(server)
      .get(`/conversations/${conversationIds[0]}`)
      .set('Cookie', `accessToken=${outsiderSession.access}`)
      .expect(404);
    const detail = await request(server)
      .get(`/conversations/${conversationIds[0]}`)
      .set('Cookie', `accessToken=${firstSession.access}`)
      .expect(200);
    const detailData = detail.body as {
      data: { id: string; participants: Array<Record<string, unknown>> };
    };
    assert.equal(detailData.data.id, conversationIds[0]);
    assert.equal(detailData.data.participants.length, 1);
    assert.deepEqual(Object.keys(detailData.data.participants[0]).sort(), [
      'avatar',
      'id',
      'name',
    ]);
  });

  void it('sends messages idempotently and enforces input, CSRF, and membership', async () => {
    const sender = await verifiedAccount();
    const recipient = await verifiedAccount();
    const outsider = await verifiedAccount();
    const senderSession = await newSession(sender.email);
    const outsiderSession = await newSession(outsider.email);
    const conversation = await createDirect(
      senderSession.access,
      recipient.id,
    ).expect(201);
    const conversationId = (conversation.body as { data: { id: string } }).data
      .id;
    const clientMessageId = randomUUID();

    await request(server)
      .post(`/conversations/${conversationId}/messages`)
      .send({ clientMessageId, content: 'hello' })
      .expect(401);
    await request(server)
      .post(`/conversations/${conversationId}/messages`)
      .set('Cookie', `accessToken=${senderSession.access}`)
      .send({ clientMessageId, content: 'hello' })
      .expect(403);
    await sendMessage(
      senderSession.access,
      conversationId,
      clientMessageId,
      ' \t ',
    ).expect(400);
    await sendMessage(
      senderSession.access,
      conversationId,
      'not-a-uuid',
      'hello',
    ).expect(400);
    await sendMessage(
      senderSession.access,
      conversationId,
      randomUUID(),
      'x'.repeat(4001),
    ).expect(400);

    const parallelRetries = await Promise.all([
      sendMessage(
        senderSession.access,
        conversationId,
        clientMessageId,
        'hello',
      ),
      sendMessage(
        senderSession.access,
        conversationId,
        clientMessageId,
        'hello',
      ),
    ]);
    assert.deepEqual(
      parallelRetries.map(({ status }) => status).sort(),
      [200, 201],
    );
    const results = parallelRetries.map(
      ({ body }) =>
        (body as { data: { id: string; senderId: string; sequence: string } })
          .data,
    );
    assert.equal(results[0].id, results[1].id);
    assert.ok(
      results.every(
        ({ senderId, sequence }) => senderId === sender.id && sequence === '1',
      ),
    );
    assert.equal(await prisma.message.count({ where: { conversationId } }), 1);
    const counterAfterRetry = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { lastSequence: true },
    });
    assert.equal(counterAfterRetry.lastSequence, 1n);

    const conflict = await sendMessage(
      senderSession.access,
      conversationId,
      clientMessageId,
      'different payload',
    ).expect(409);
    assert.equal(
      (conflict.body as { code: string }).code,
      'MESSAGE_IDEMPOTENCY_CONFLICT',
    );
    assert.equal(await prisma.message.count({ where: { conversationId } }), 1);
    const maxLengthId = randomUUID();
    await sendMessage(
      senderSession.access,
      conversationId,
      maxLengthId,
      'x'.repeat(4000),
    ).expect(201);
    const maxLengthMessage = await prisma.message.findUniqueOrThrow({
      where: {
        conversationId_senderId_clientMessageId: {
          conversationId,
          senderId: sender.id,
          clientMessageId: maxLengthId,
        },
      },
      select: { content: true },
    });
    assert.equal(maxLengthMessage.content?.length, 4000);
    await sendMessage(
      outsiderSession.access,
      conversationId,
      randomUUID(),
      'not a member',
    ).expect(404);
    await readMessages(outsiderSession.access, conversationId).expect(404);
    await readMessages(senderSession.access, conversationId, {
      before: '1',
      afterSequence: '0',
    }).expect(400);
    await readMessages(senderSession.access, conversationId, {
      before: '01',
    }).expect(400);
    await readMessages(senderSession.access, conversationId, {
      limit: '101',
    }).expect(400);
    await readMessages(senderSession.access, conversationId, {
      afterSequence: '9223372036854775808',
    }).expect(400);
  });

  void it('serializes concurrent message sequences and pages history and catch-up', async () => {
    const first = await verifiedAccount();
    const second = await verifiedAccount();
    const firstSession = await newSession(first.email);
    const secondSession = await newSession(second.email);
    const conversation = await createDirect(
      firstSession.access,
      second.id,
    ).expect(201);
    const conversationId = (conversation.body as { data: { id: string } }).data
      .id;

    const sends = await Promise.all([
      ...Array.from({ length: 6 }, (_, index) =>
        sendMessage(
          firstSession.access,
          conversationId,
          randomUUID(),
          `first ${index}`,
        ),
      ),
      ...Array.from({ length: 6 }, (_, index) =>
        sendMessage(
          secondSession.access,
          conversationId,
          randomUUID(),
          `second ${index}`,
        ),
      ),
    ]);
    assert.ok(sends.every(({ status }) => status === 201));
    const sentSequences = sends.map(({ body }) =>
      BigInt((body as { data: { sequence: string } }).data.sequence),
    );
    assert.deepEqual(
      sentSequences.slice().sort((left, right) => (left < right ? -1 : 1)),
      Array.from({ length: 12 }, (_, index) => BigInt(index + 1)),
    );

    const stored = await prisma.message.findMany({
      where: { conversationId },
      orderBy: { sequence: 'asc' },
    });
    assert.equal(stored.length, 12);
    assert.deepEqual(
      stored.map(({ sequence }) => sequence),
      Array.from({ length: 12 }, (_, index) => BigInt(index + 1)),
    );
    const conversationRecord = await prisma.conversation.findUniqueOrThrow({
      where: { id: conversationId },
      select: { lastSequence: true, lastMessageAt: true },
    });
    assert.equal(conversationRecord.lastSequence, 12n);
    assert.equal(
      conversationRecord.lastMessageAt?.toISOString(),
      stored.at(-1)?.createdAt.toISOString(),
    );

    const newest = await readMessages(firstSession.access, conversationId)
      .query({ limit: 5 })
      .expect(200);
    let page = newest.body as {
      data: {
        items: Array<{ sequence: string }>;
        nextCursor: string | null;
        hasMore: boolean;
      };
    };
    assert.deepEqual(
      page.data.items.map(({ sequence }) => sequence),
      ['12', '11', '10', '9', '8'],
    );
    assert.equal(page.data.nextCursor, '8');
    assert.equal(page.data.hasMore, true);

    const older = await readMessages(firstSession.access, conversationId, {
      before: page.data.nextCursor as string,
      limit: '5',
    }).expect(200);
    page = older.body as typeof page;
    assert.deepEqual(
      page.data.items.map(({ sequence }) => sequence),
      ['7', '6', '5', '4', '3'],
    );
    assert.equal(page.data.nextCursor, '3');
    assert.equal(page.data.hasMore, true);

    const oldest = await readMessages(firstSession.access, conversationId, {
      before: page.data.nextCursor as string,
      limit: '5',
    }).expect(200);
    page = oldest.body as typeof page;
    assert.deepEqual(
      page.data.items.map(({ sequence }) => sequence),
      ['2', '1'],
    );
    assert.equal(page.data.nextCursor, null);
    assert.equal(page.data.hasMore, false);

    const catchUp = await readMessages(firstSession.access, conversationId, {
      afterSequence: '4',
      limit: '3',
    }).expect(200);
    page = catchUp.body as typeof page;
    assert.deepEqual(
      page.data.items.map(({ sequence }) => sequence),
      ['5', '6', '7'],
    );
    assert.equal(page.data.nextCursor, '7');
    assert.equal(page.data.hasMore, true);

    const catchUpRemainder = await readMessages(
      firstSession.access,
      conversationId,
      { afterSequence: page.data.nextCursor as string, limit: '100' },
    ).expect(200);
    page = catchUpRemainder.body as typeof page;
    assert.deepEqual(
      page.data.items.map(({ sequence }) => sequence),
      ['8', '9', '10', '11', '12'],
    );
    assert.equal(page.data.nextCursor, null);
    assert.equal(page.data.hasMore, false);
  });

  void it('uploads public avatars and private chat images, reauthorizes reads and cleans retired assets', async () => {
    const owner = await verifiedAccount();
    const member = await verifiedAccount();
    const outsider = await verifiedAccount();
    const [ownerSession, memberSession, outsiderSession] = await Promise.all([
      newSession(owner.email),
      newSession(member.email),
      newSession(outsider.email),
    ]);
    const appInstance = app;
    assert.ok(appInstance);
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAEUlEQVQImWP4z8AARwgWXg4ArpMP8bh5W0YAAAAASUVORK5CYII=',
      'base64',
    );
    const headers = (access: string) => ({
      Cookie: `accessToken=${access}`,
      'X-CSRF-Protection': '1',
    });
    const avatar = () =>
      request(server)
        .patch('/users/me/avatar')
        .set(headers(ownerSession.access))
        .attach('file', image, {
          filename: 'profile.png',
          contentType: 'image/png',
        });
    await avatar().expect(200);
    const initial = await prisma.user.findUniqueOrThrow({
      where: { id: owner.id },
    });
    assert.ok(initial.avatarAssetId);
    await avatar().expect(200);
    assert.equal(
      (
        await prisma.mediaAsset.findUniqueOrThrow({
          where: { id: initial.avatarAssetId },
        })
      ).state,
      'DELETING',
    );

    const group = await request(server)
      .post('/conversations/group')
      .set(headers(ownerSession.access))
      .send({ name: 'Private media', memberIds: [member.id] })
      .expect(201);
    const { id } = (group.body as { data: { id: string } }).data;
    const groupAvatar = (access: string, file = image) =>
      request(server)
        .patch(`/conversations/${id}/avatar`)
        .set(headers(access))
        .attach('file', file, {
          filename: 'group.png',
          contentType: 'image/png',
        });
    await groupAvatar(memberSession.access).expect(403);
    await groupAvatar(outsiderSession.access).expect(404);
    await groupAvatar(ownerSession.access, Buffer.from('not an image')).expect(
      415,
    );
    await groupAvatar(
      ownerSession.access,
      Buffer.alloc(2 * 1024 * 1024 + 1),
    ).expect(413);
    const groupSocket = await connectChat(memberSession.access);
    try {
      const update = nextChatEvent<{ conversationId: string }>(
        groupSocket,
        'group:updated',
      );
      await groupAvatar(ownerSession.access).expect(200);
      assert.deepEqual(await update, { conversationId: id });
    } finally {
      groupSocket.disconnect();
    }
    const firstGroupAvatar = await prisma.conversation.findUniqueOrThrow({
      where: { id },
      select: { avatar: true, avatarAssetId: true },
    });
    assert.ok(firstGroupAvatar.avatarAssetId);
    const firstGroupAssetId = firstGroupAvatar.avatarAssetId;
    const firstGroupAsset = await prisma.mediaAsset.findUniqueOrThrow({
      where: { id: firstGroupAssetId },
    });
    assert.equal(
      firstGroupAvatar.avatar,
      `https://images.example.test/${firstGroupAsset.publicId}.webp`,
    );
    const groupAvatarResponse = await groupAvatar(ownerSession.access).expect(
      200,
    );
    assert.notEqual(
      (groupAvatarResponse.body as { data: { avatar: string } }).data.avatar,
      firstGroupAvatar.avatar,
    );
    assert.equal(
      (
        await prisma.mediaAsset.findUniqueOrThrow({
          where: { id: firstGroupAssetId },
        })
      ).state,
      'DELETING',
    );
    const memberGroup = await request(server)
      .get(`/conversations/${id}`)
      .set(headers(memberSession.access))
      .expect(200);
    assert.equal(
      (memberGroup.body as { data: { avatar: string } }).data.avatar,
      (groupAvatarResponse.body as { data: { avatar: string } }).data.avatar,
    );
    const clientMessageId = randomUUID();
    const upload = (access: string, file = image) =>
      request(server)
        .post(`/conversations/${id}/attachments`)
        .set(headers(access))
        .field('clientMessageId', clientMessageId)
        .attach('file', file, {
          filename: 'chat.png',
          contentType: 'image/png',
        });
    await upload(outsiderSession.access).expect(404);
    await upload(ownerSession.access, Buffer.from('not an image')).expect(415);
    await upload(ownerSession.access, Buffer.alloc(5 * 1024 * 1024 + 1)).expect(
      413,
    );
    const sent = await upload(ownerSession.access).expect(201);
    const message = (
      sent.body as {
        data: {
          id: string;
          type: string;
          attachment: { id: string; url: string };
          originalPayloadHash?: string;
        };
      }
    ).data;
    assert.equal(message.type, 'IMAGE');
    assert.equal(message.originalPayloadHash, undefined);
    const replay = await upload(ownerSession.access).expect(200);
    assert.deepEqual(replay.body, sent.body);
    assert.equal(
      await prisma.attachment.count({ where: { messageId: message.id } }),
      1,
    );
    const attachment = await prisma.attachment.findUniqueOrThrow({
      where: { id: message.attachment.id },
      include: { asset: true },
    });
    assert.ok(attachment.asset);
    assert.equal(attachment.asset.restricted, true);
    const path = message.attachment.url;
    await request(server)
      .get(path)
      .set(headers(outsiderSession.access))
      .expect(404);
    await request(server)
      .get(path)
      .set(headers(memberSession.access))
      .expect('Content-Type', /image\/webp/)
      .expect(200);
    const shared = async (
      access: string,
      peerId: string,
      kind: 'photos' | 'links',
      before?: string,
    ) =>
      responseData<{
        conversationId: string | null;
        items: { id: string; attachmentId: string | null; links: string[] }[];
        nextCursor: string | null;
      }>(
        await request(server)
          .get(`/conversations/direct/${peerId}/shared`)
          .set(headers(access))
          .query({ kind, limit: 1, ...(before && { before }) })
          .expect(200),
      );
    assert.equal(
      (await shared(memberSession.access, owner.id, 'photos')).conversationId,
      null,
    );
    const direct = responseData<{ id: string }>(
      await createDirect(ownerSession.access, member.id).expect(201),
    ).id;
    const directPhoto = responseData<{
      id: string;
      attachment: { id: string; url: string };
    }>(
      await request(server)
        .post(`/conversations/${direct}/attachments`)
        .set(headers(ownerSession.access))
        .field('clientMessageId', randomUUID())
        .attach('file', image, {
          filename: 'chat.png',
          contentType: 'image/png',
        })
        .expect(201),
    );
    await sendMessage(
      ownerSession.access,
      direct,
      randomUUID(),
      'See https://example.test/first.',
    ).expect(201);
    await sendMessage(
      memberSession.access,
      direct,
      randomUUID(),
      'See http://example.test/second!',
    ).expect(201);
    const photos = await shared(memberSession.access, owner.id, 'photos');
    assert.equal(photos.conversationId, direct);
    assert.deepEqual(
      photos.items.map(({ attachmentId }) => attachmentId),
      [directPhoto.attachment.id],
    );
    assert.deepEqual(
      (await shared(outsiderSession.access, owner.id, 'photos')).items,
      [],
    );
    const latestLinks = await shared(memberSession.access, owner.id, 'links');
    assert.deepEqual(latestLinks.items[0].links, [
      'http://example.test/second',
    ]);
    assert.ok(latestLinks.nextCursor);
    assert.deepEqual(
      (
        await shared(
          memberSession.access,
          owner.id,
          'links',
          latestLinks.nextCursor,
        )
      ).items[0].links,
      ['https://example.test/first'],
    );
    await request(server)
      .delete(`/conversations/${direct}/messages/${directPhoto.id}/me`)
      .set(headers(memberSession.access))
      .expect(200);
    assert.deepEqual(
      (await shared(memberSession.access, owner.id, 'photos')).items,
      [],
    );
    await request(server)
      .get(directPhoto.attachment.url)
      .set(headers(memberSession.access))
      .expect(404);
    assert.equal(
      (await shared(ownerSession.access, member.id, 'photos')).items.length,
      1,
    );
    await request(server)
      .patch(`/conversations/${direct}/state`)
      .set(headers(memberSession.access))
      .send({ action: 'delete' })
      .expect(200);
    assert.deepEqual(
      (await shared(memberSession.access, owner.id, 'links')).items,
      [],
    );

    await request(server)
      .delete(`/conversations/${id}/members/${member.id}`)
      .set(headers(ownerSession.access))
      .expect(200);
    await request(server)
      .post(`/conversations/${id}/members`)
      .set(headers(ownerSession.access))
      .send({ userId: member.id })
      .expect(200);
    await request(server)
      .get(path)
      .set(headers(memberSession.access))
      .expect(404);
    await request(server)
      .delete(`/conversations/${id}/messages/${message.id}`)
      .set(headers(ownerSession.access))
      .expect(200);
    await request(server)
      .get(path)
      .set(headers(ownerSession.access))
      .expect(404);
    await appInstance.get(ImageStorageService).cleanExpiredAssets();
    assert.equal(storedImages.has(attachment.asset.publicId), false);
    assert.equal(
      await prisma.mediaAsset.findUnique({
        where: { id: firstGroupAssetId },
      }),
      null,
    );
    assert.equal(
      await prisma.mediaAsset.findUnique({
        where: { id: initial.avatarAssetId },
      }),
      null,
    );
  });

  void it('searches literal text and only within the current group membership period', async () => {
    const creator = await verifiedAccount();
    const member = await verifiedAccount();
    const outsider = await newSession((await verifiedAccount()).email);
    const [creatorSession, memberSession] = await Promise.all([
      newSession(creator.email),
      newSession(member.email),
    ]);
    const headers = (access: string) => ({
      Cookie: `accessToken=${access}`,
      'X-CSRF-Protection': '1',
    });
    const group = await request(server)
      .post('/conversations/group')
      .set(headers(creatorSession.access))
      .send({ name: 'Search group', memberIds: [] })
      .expect(201);
    const { id } = (group.body as { data: { id: string } }).data;
    const base = `/conversations/${id}`;
    await sendMessage(
      creatorSession.access,
      id,
      randomUUID(),
      'Hidden 100% complete',
    ).expect(201);
    await request(server)
      .post(`${base}/members`)
      .set(headers(creatorSession.access))
      .send({ userId: member.id })
      .expect(200);
    await sendMessage(
      creatorSession.access,
      id,
      randomUUID(),
      '100x complete',
    ).expect(201);
    await sendMessage(
      creatorSession.access,
      id,
      randomUUID(),
      'Visible 100% complete',
    ).expect(201);
    const removed = await sendMessage(
      creatorSession.access,
      id,
      randomUUID(),
      'Deleted 100% complete',
    ).expect(201);
    const messageId = (removed.body as { data: { id: string } }).data.id;
    await request(server)
      .delete(`${base}/messages/${messageId}`)
      .set(headers(creatorSession.access))
      .expect(200);
    const search = (access: string) =>
      request(server)
        .get(`${base}/messages/search`)
        .set(headers(access))
        .query({ q: '100%' });
    await search(outsider.access).expect(404);
    const found = await search(memberSession.access).expect(200);
    const items = (found.body as { data: { items: { content: string }[] } })
      .data.items;
    assert.deepEqual(
      items.map(({ content }) => content),
      ['Visible 100% complete'],
    );
  });

  void it('queues one visible in-app notification and revokes inbox access with group membership', async () => {
    const sender = await verifiedAccount();
    const recipient = await verifiedAccount();
    const senderSession = await newSession(sender.email);
    const recipientSession = await newSession(recipient.email);
    const headers = (access: string) => ({
      Cookie: `accessToken=${access}`,
      'X-CSRF-Protection': '1',
    });
    const added = await request(server)
      .post('/conversations/group')
      .set(headers(senderSession.access))
      .send({ name: 'Notification group', memberIds: [recipient.id] })
      .expect(201);
    const { id } = (added.body as { data: { id: string } }).data;
    const clientId = randomUUID();
    const sent = await sendMessage(
      senderSession.access,
      id,
      clientId,
      'Notification test',
    ).expect(201);
    await sendMessage(
      senderSession.access,
      id,
      clientId,
      'Notification test',
    ).expect(200);
    const messageId = (sent.body as { data: { id: string } }).data.id;
    let found: { id: string; readAt: Date | null } | null = null;
    for (let attempt = 0; attempt < 100 && !found; attempt++) {
      found = await prisma.notification.findFirst({
        where: { messageId, userId: recipient.id },
      });
      if (!found) await new Promise<void>((resolve) => setTimeout(resolve, 50));
    }
    assert.ok(found);
    assert.equal(found.readAt, null);
    assert.equal(await prisma.notification.count({ where: { messageId } }), 1);
    const listed = await request(server)
      .get('/notifications')
      .set(headers(recipientSession.access))
      .expect(200);
    const items = (
      listed.body as { data: { items: { id: string; messageId: string }[] } }
    ).data.items;
    assert.deepEqual(
      items.map(({ messageId: notified }) => notified),
      [messageId],
    );
    await request(server)
      .patch(`/notifications/${found.id}/read`)
      .set(headers(senderSession.access))
      .expect(404);
    await request(server)
      .patch(`/notifications/${found.id}/read`)
      .set(headers(recipientSession.access))
      .expect(200);
    await request(server)
      .delete(`/conversations/${id}/members/${recipient.id}`)
      .set(headers(senderSession.access))
      .expect(200);
    await request(server)
      .patch(`/notifications/${found.id}/read`)
      .set(headers(recipientSession.access))
      .expect(404);
    const hidden = await request(server)
      .get('/notifications')
      .set(headers(recipientSession.access))
      .expect(200);
    assert.deepEqual(
      (hidden.body as { data: { items: unknown[] } }).data.items,
      [],
    );
  });

  void it('relays messages and revocation across two Redis-backed API instances', async () => {
    const creator = await verifiedAccount();
    const member = await verifiedAccount();
    const creatorSession = await newSession(creator.email);
    const memberSession = await newSession(member.email);
    const headers = (access: string) => ({
      Cookie: `accessToken=${access}`,
      'X-CSRF-Protection': '1',
    });
    const group = await request(server)
      .post('/conversations/group')
      .set(headers(creatorSession.access))
      .send({ name: 'Cluster group', memberIds: [member.id] })
      .expect(201);
    const { id } = (group.body as { data: { id: string } }).data;
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmailDeliveryService)
      .useValue({ send: () => undefined })
      .overrideProvider(CloudinaryService)
      .useValue({})
      .compile();
    const second = module.createNestApplication({ logger: false });
    const sockets: Socket[] = [];
    try {
      second.use(cookieParser());
      await configureRedisSocketAdapter(second);
      await second.listen(0);
      const remote = await connectChat(
        memberSession.access,
        frontendOrigin,
        second.getHttpServer() as Server,
      );
      sockets.push(remote);
      const local = await connectChat(creatorSession.access);
      sockets.push(local);
      const room = { conversationId: id };
      assert.ok((await chatAck(remote, 'conversation:join', room)).success);
      assert.ok((await chatAck(local, 'conversation:join', room)).success);
      const typed = nextChatEvent<{ isTyping: boolean }>(
        remote,
        'typing:updated',
      );
      assert.ok((await chatAck(local, 'typing:start', room)).success);
      assert.equal((await typed).isTyping, true);
      const received = nextChatEvent<{ content: string }>(
        remote,
        'message:new',
      );
      await sendMessage(
        creatorSession.access,
        id,
        randomUUID(),
        'Across instances',
      ).expect(201);
      assert.equal((await received).content, 'Across instances');
      const revoked = nextChatEvent(remote, 'group:membership-revoked');
      await request(server)
        .delete(`/conversations/${id}/members/${member.id}`)
        .set(headers(creatorSession.access))
        .expect(200);
      await revoked;
      assert.equal(
        (await chatAck(remote, 'conversation:join', room)).success,
        false,
      );
      const disconnected = nextChatEvent(remote, 'disconnect');
      await logout(memberSession.access).expect(200);
      assert.equal(await disconnected, 'io server disconnect');
    } finally {
      for (const socket of sockets) socket.disconnect();
      await second.close();
    }
  });

  void it('enforces group roles, history boundaries and multi-device membership revocation', async () => {
    const creator = await verifiedAccount();
    const admin = await verifiedAccount();
    const member = await verifiedAccount();
    const creatorSession = await newSession(creator.email);
    const adminSession = await newSession(admin.email);
    const memberSession = await newSession(member.email);
    const csrf = (access: string) => ({
      Cookie: `accessToken=${access}`,
      'X-CSRF-Protection': '1',
    });
    await createDirect(memberSession.access, admin.id).expect(201);
    const created = await request(server)
      .post('/conversations/group')
      .set(csrf(creatorSession.access))
      .send({ name: 'Study group', memberIds: [admin.id] })
      .expect(201);
    const { id } = (created.body as { data: { id: string } }).data;
    const root = `/conversations/${id}`;
    const detail = (access: string) =>
      request(server).get(root).set(csrf(access));
    const add = (access: string) =>
      request(server)
        .post(`${root}/members`)
        .set(csrf(access))
        .send({ userId: member.id });
    const setRole = (access: string, userId: string, role: string) =>
      request(server)
        .patch(`${root}/members/${userId}`)
        .set(csrf(access))
        .send({ role });
    const leave = (access: string) =>
      request(server).post(`${root}/leave`).set(csrf(access));
    const mark = (sequence: string) =>
      request(server)
        .post(`${root}/read`)
        .set(csrf(memberSession.access))
        .send({ sequence });
    const room = { conversationId: id };

    await add(adminSession.access).expect(403);
    await setRole(adminSession.access, admin.id, 'ADMIN').expect(403);
    await detail(memberSession.access).expect(404);
    assert.equal(
      responseData<{ myRole: string }>(
        await detail(creatorSession.access).expect(200),
      ).myRole,
      'ADMIN',
    );
    await setRole(creatorSession.access, creator.id, 'MEMBER').expect(409);
    await setRole(creatorSession.access, admin.id, 'ADMIN').expect(200);
    await setRole(adminSession.access, creator.id, 'MEMBER').expect(200);
    await setRole(adminSession.access, creator.id, 'ADMIN').expect(200);
    await request(server)
      .patch(root)
      .set(csrf(adminSession.access))
      .send({ name: 'Renamed' })
      .expect(200);
    const old = await sendMessage(
      creatorSession.access,
      id,
      randomUUID(),
      'Before join',
    ).expect(201);
    const oldId = (old.body as { data: { id: string } }).data.id;
    const attempts = await Promise.all([
      add(adminSession.access).expect(200),
      add(adminSession.access).expect(200),
    ]);
    const changedFlags = attempts.map(
      ({ body }) => (body as { data: { changed: boolean } }).data.changed,
    );
    assert.deepEqual(changedFlags.sort(), [false, true]);
    assert.equal(
      await prisma.conversationMember.count({
        where: { conversationId: id, userId: member.id },
      }),
      1,
    );
    const joined = (await detail(memberSession.access).expect(200)).body as {
      data: {
        lastMessage: unknown;
        lastMessageAt: unknown;
        unreadCount: number;
        myRole: string;
        joinedAfterSequence: string;
      };
    };
    assert.equal(joined.data.myRole, 'MEMBER');
    assert.equal(joined.data.joinedAfterSequence, '1');
    assert.equal(joined.data.lastMessage, null);
    assert.equal(joined.data.lastMessageAt, null);
    assert.equal(joined.data.unreadCount, 0);
    const firstPage = (
      await request(server)
        .get('/conversations')
        .set(csrf(memberSession.access))
        .query({ limit: 1 })
        .expect(200)
    ).body as {
      data: { items: { id: string }[]; nextCursor: string };
    };
    assert.equal(firstPage.data.items[0]?.id, id);
    const cursor = JSON.parse(
      Buffer.from(firstPage.data.nextCursor, 'base64url').toString(),
    ) as {
      lastMessageAt: string | null;
    };
    assert.equal(cursor.lastMessageAt, null);
    const secondPage = (
      await request(server)
        .get('/conversations')
        .set(csrf(memberSession.access))
        .query({ limit: 1, cursor: firstPage.data.nextCursor })
        .expect(200)
    ).body as {
      data: { items: { type: string }[] };
    };
    assert.equal(secondPage.data.items[0]?.type, 'DIRECT');
    await mark('1').expect(400);

    const device1 = await connectChat(memberSession.access);
    const sockets = [device1];
    try {
      const device2 = await connectChat(memberSession.access);
      sockets.push(device2);
      for (const socket of sockets)
        assert.ok((await chatAck(socket, 'conversation:join', room)).success);
      const received = nextChatEvent<{
        replyToId: string | null;
        replyTo: unknown;
      }>(device1, 'message:new');
      await request(server)
        .post(`${root}/messages`)
        .set(csrf(creatorSession.access))
        .send({
          clientMessageId: randomUUID(),
          content: 'Reply after join',
          replyToId: oldId,
        })
        .expect(201);
      const wire = await received;
      assert.equal(wire.replyTo, null);
      assert.equal(wire.replyToId, null);
      const history = (await readMessages(memberSession.access, id).expect(200))
        .body as {
        data: { items: { sequence: string; replyToId: string | null }[] };
      };
      assert.deepEqual(
        history.data.items.map(({ sequence, replyToId }) => ({
          sequence,
          replyToId,
        })),
        [{ sequence: '2', replyToId: null }],
      );
      const userMessage = {
        ...room,
        clientMessageId: randomUUID(),
        content: 'From first membership',
      };
      const sent = await chatAck(device1, 'message:send', userMessage);
      assert.ok(sent.success);
      const sentId = sent.data?.id;
      assert.ok(typeof sentId === 'string');
      const revoke1 = nextChatEvent(device1, 'group:membership-revoked');
      const revoke2 = nextChatEvent(device2, 'group:membership-revoked');
      const racingMessageId = randomUUID();
      const [remove, , racingSend] = await Promise.all([
        request(server)
          .delete(`${root}/members/${member.id}`)
          .set(csrf(adminSession.access))
          .expect(200),
        chatAck(device2, 'conversation:join', room),
        chatAck(device1, 'message:send', {
          ...userMessage,
          clientMessageId: racingMessageId,
        }),
      ]);
      assert.equal(remove.status, 200);
      await Promise.all([revoke1, revoke2]);
      assert.equal(
        await prisma.message.count({
          where: { conversationId: id, clientMessageId: racingMessageId },
        }),
        racingSend.success ? 1 : 0,
      );
      await readMessages(memberSession.access, id).expect(404);
      await detail(memberSession.access).expect(404);
      await mark('2').expect(404);
      assert.equal(
        (
          await chatAck(device2, 'message:send', {
            ...userMessage,
            clientMessageId: randomUUID(),
          })
        ).success,
        false,
      );
      assert.equal(
        (await chatAck(device1, 'typing:start', room)).success,
        false,
      );

      let leaked = false;
      for (const socket of sockets)
        socket.once('message:new', () => {
          leaked = true;
        });
      const creatorSocket = await connectChat(creatorSession.access);
      sockets.push(creatorSocket);
      const creatorEvent = nextChatEvent(creatorSocket, 'message:new');
      await sendMessage(
        creatorSession.access,
        id,
        randomUUID(),
        'While absent',
      ).expect(201);
      await creatorEvent;
      assert.equal(leaked, false);
      await add(adminSession.access).expect(200);
      const bounded = (
        await readMessages(memberSession.access, id, {
          afterSequence: '0',
        }).expect(200)
      ).body as {
        data: { items: unknown[] };
      };
      assert.deepEqual(bounded.data.items, []);
      await request(server)
        .patch(`${root}/messages/${sentId}`)
        .set(csrf(memberSession.access))
        .send({ content: 'Cannot edit from an old period' })
        .expect(404);
      const replay = await chatAck(device2, 'message:send', userMessage);
      assert.ok(!replay.success);
      assert.equal(replay.code, 'MESSAGE_IDEMPOTENCY_CONFLICT');
      assert.equal(
        (await chatAck(device1, 'typing:start', room)).success,
        false,
      );
      assert.ok((await chatAck(device1, 'conversation:join', room)).success);
      assert.ok((await chatAck(device1, 'typing:start', room)).success);
      await leave(creatorSession.access).expect(200);
      await detail(creatorSession.access).expect(404);
      assert.equal(
        await prisma.conversationMember.count({
          where: { conversationId: id, leftAt: null, role: 'ADMIN' },
        }),
        1,
      );
      const updated = nextChatEvent<{ conversationId: string }>(
        device1,
        'group:updated',
      );
      await leave(adminSession.access).expect(200);
      assert.deepEqual(await updated, room);
      assert.equal(
        responseData<{ myRole: string }>(
          await detail(memberSession.access).expect(200),
        ).myRole,
        'ADMIN',
      );
      await leave(memberSession.access).expect(200);
      assert.equal(
        await prisma.conversationMember.count({
          where: { conversationId: id, leftAt: null },
        }),
        0,
      );
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });

  void it('serializes concurrent group demotions, removals and departures', async () => {
    const [first, second, member] = await Promise.all([
      verifiedAccount(),
      verifiedAccount(),
      verifiedAccount(),
    ]);
    const [firstSession, secondSession] = await Promise.all([
      newSession(first.email),
      newSession(second.email),
    ]);
    const auth = (access: string) => ({
      Cookie: `accessToken=${access}`,
      'X-CSRF-Protection': '1',
    });
    const setRole = (
      id: string,
      access: string,
      userId: string,
      role: string,
    ) =>
      request(server)
        .patch(`/conversations/${id}/members/${userId}`)
        .set(auth(access))
        .send({ role });
    const remove = (id: string, access: string, userId: string) =>
      request(server)
        .delete(`/conversations/${id}/members/${userId}`)
        .set(auth(access));
    const leave = (id: string, access: string) =>
      request(server).post(`/conversations/${id}/leave`).set(auth(access));
    const active = (id: string) =>
      prisma.conversationMember.findMany({
        where: { conversationId: id, leftAt: null },
        orderBy: [{ joinedAt: 'asc' }, { id: 'asc' }],
        select: { userId: true, role: true },
      });
    async function group(name: string) {
      const result = await request(server)
        .post('/conversations/group')
        .set(auth(firstSession.access))
        .send({ name, memberIds: [second.id, member.id] })
        .expect(201);
      const { id } = responseData<{ id: string }>(result);
      await setRole(id, firstSession.access, second.id, 'ADMIN').expect(200);
      return id;
    }

    const demotionGroup = await group('Concurrent group role changes');
    const demotions = await Promise.all([
      setRole(demotionGroup, firstSession.access, first.id, 'MEMBER'),
      setRole(demotionGroup, secondSession.access, second.id, 'MEMBER'),
    ]);
    assert.deepEqual(demotions.map(({ status }) => status).sort(), [200, 409]);
    const remaining = (await active(demotionGroup)).filter(
      ({ role }) => role === 'ADMIN',
    );
    assert.equal(remaining.length, 1);
    const lastAdminAccess =
      remaining[0].userId === first.id
        ? firstSession.access
        : secondSession.access;
    const [removal, departure] = await Promise.all([
      remove(demotionGroup, lastAdminAccess, member.id),
      leave(demotionGroup, lastAdminAccess),
    ]);
    assert.ok([200, 404].includes(removal.status));
    assert.equal(departure.status, 200);
    const successors = await active(demotionGroup);
    assert.equal(successors.length, removal.status === 200 ? 1 : 2);
    assert.equal(successors[0].role, 'ADMIN');
    assert.equal(successors.filter(({ role }) => role === 'ADMIN').length, 1);

    const removalGroup = await group('Concurrent group removals');
    const removals = await Promise.all([
      remove(removalGroup, firstSession.access, second.id),
      remove(removalGroup, secondSession.access, first.id),
    ]);
    assert.deepEqual(removals.map(({ status }) => status).sort(), [200, 404]);
    const survivors = await active(removalGroup);
    assert.equal(survivors.length, 2);
    assert.equal(survivors.filter(({ role }) => role === 'ADMIN').length, 1);

    const departureGroup = await group('Concurrent group departures');
    await Promise.all([
      leave(departureGroup, firstSession.access).expect(200),
      leave(departureGroup, secondSession.access).expect(200),
    ]);
    assert.deepEqual(await active(departureGroup), [
      { userId: member.id, role: 'ADMIN' },
    ]);
  });

  void it('keeps replies, tombstones, retries and concurrent read receipts consistent', async () => {
    const sender = await verifiedAccount();
    const recipient = await verifiedAccount();
    const outsider = await verifiedAccount();
    const senderSession = await newSession(sender.email);
    const recipientSession = await newSession(recipient.email);
    const outsiderSession = await newSession(outsider.email);
    const created = await createDirect(
      senderSession.access,
      recipient.id,
    ).expect(201);
    const { id } = (created.body as { data: { id: string } }).data;
    const other = await createDirect(senderSession.access, outsider.id).expect(
      201,
    );
    const otherId = (other.body as { data: { id: string } }).data.id;
    const base = `/conversations/${id}`;
    const cookie = (access: string) => `accessToken=${access}`;
    const detail = () =>
      request(server).get(base).set('Cookie', cookie(recipientSession.access));
    const clientMessageId = randomUUID();
    const original = 'Original private text';
    const initial = await sendMessage(
      senderSession.access,
      id,
      clientMessageId,
      original,
    ).expect(201);
    const { id: messageId } = (initial.body as { data: { id: string } }).data;
    const edit = (access: string, content = 'Edited text') =>
      request(server)
        .patch(`${base}/messages/${messageId}`)
        .set('Cookie', cookie(access))
        .set('X-CSRF-Protection', '1')
        .send({ content });
    const read = (sequence: string, access = recipientSession.access) =>
      request(server)
        .post(`${base}/read`)
        .set('Cookie', cookie(access))
        .set('X-CSRF-Protection', '1')
        .send({ sequence });

    await prisma.message.update({
      where: { id: messageId },
      data: { originalPayloadHash: null },
    });
    const socket = await connectChat(recipientSession.access);
    try {
      await edit(recipientSession.access).expect(404);
      await edit(outsiderSession.access).expect(404);
      const updateEvent = nextChatEvent<{ content: string }>(
        socket,
        'message:updated',
      );
      await edit(senderSession.access).expect(200);
      assert.equal((await updateEvent)?.content, 'Edited text');
      await sendMessage(
        senderSession.access,
        id,
        clientMessageId,
        original,
      ).expect(200);
      await sendMessage(
        senderSession.access,
        id,
        clientMessageId,
        'Edited text',
      ).expect(409);

      const reply = {
        clientMessageId: randomUUID(),
        content: 'Reply',
        replyToId: messageId,
      };
      await request(server)
        .post(`/conversations/${otherId}/messages`)
        .set('Cookie', cookie(senderSession.access))
        .set('X-CSRF-Protection', '1')
        .send(reply)
        .expect(404);
      const sentReply = await chatAck(socket, 'message:send', {
        conversationId: id,
        ...reply,
      });
      assert.ok(sentReply.success);
      const replyId = sentReply.data?.id;
      assert.equal(typeof replyId, 'string');
      await sendMessage(senderSession.access, id, randomUUID(), 'Third').expect(
        201,
      );
      const beforeRead = (await detail().expect(200)).body as {
        data: { unreadCount: number };
      };
      assert.equal(beforeRead.data.unreadCount, 2);
      await read('4').expect(400);
      await read('1', outsiderSession.access).expect(404);
      const readEvent = nextChatEvent(socket, 'message:read');
      await Promise.all([read('1').expect(200), read('3').expect(200)]);
      await readEvent;
      const stored = await prisma.conversationMember.findUniqueOrThrow({
        where: {
          conversationId_userId: { conversationId: id, userId: recipient.id },
        },
      });
      assert.equal(stored.lastReadSequence, 3n);
      const older = await chatAck(socket, 'message:mark-read', {
        conversationId: id,
        sequence: '1',
      });
      assert.ok(older.success);
      assert.equal(older.data?.sequence, '3');
      const afterRead = (await detail().expect(200)).body as {
        data: { unreadCount: number };
      };
      assert.equal(afterRead.data.unreadCount, 0);

      const deleteEvent = nextChatEvent<{ content: null }>(
        socket,
        'message:deleted',
      );
      const remove = request(server)
        .delete(`${base}/messages/${messageId}`)
        .set('Cookie', cookie(senderSession.access))
        .set('X-CSRF-Protection', '1');
      const [updated, deleted] = await Promise.all([
        edit(senderSession.access, 'Concurrent edit'),
        remove,
      ]);
      assert.ok([200, 409].includes(updated.status));
      assert.equal(deleted.status, 200);
      assert.equal((await deleteEvent)?.content, null);
      const replay = await sendMessage(
        senderSession.access,
        id,
        clientMessageId,
        original,
      ).expect(200);
      const replayData = (replay.body as { data: Record<string, unknown> })
        .data;
      assert.equal(replayData.content, null);
      assert.equal(replayData.originalPayloadHash, undefined);
      const history = await readMessages(recipientSession.access, id).expect(
        200,
      );
      const { items } = (
        history.body as {
          data: {
            items: {
              content: string | null;
              replyTo: { id: string; deletedAt: string | null } | null;
            }[];
          };
        }
      ).data;
      assert.equal(items[1]?.replyTo?.id, messageId);
      assert.ok(items[1]?.replyTo?.deletedAt);
      assert.equal(items[2]?.content, null);
      const socketEdit = await chatAck(socket, 'message:edit', {
        conversationId: id,
        messageId: replyId,
        content: 'Updated reply',
      });
      assert.ok(socketEdit.success);
      assert.equal(socketEdit.data?.content, 'Updated reply');
      const socketDelete = await chatAck(socket, 'message:delete', {
        conversationId: id,
        messageId: replyId,
      });
      assert.ok(socketDelete.success);
      assert.equal(socketDelete.data?.content, null);
      assert.equal(
        await prisma.message.count({ where: { conversationId: id } }),
        3,
      );
    } finally {
      socket.disconnect();
    }
  });

  void it('hides a message only for its viewer across history, search, preview and unread counts', async () => {
    const passwordHash = await argon2.hash(password);
    const [sender, recipient, outsider] = await Promise.all(
      ['Sender', 'Recipient', 'Outsider'].map((name) =>
        prisma.user.create({
          data: {
            name,
            username: newUsername(),
            email: newEmail(),
            password: passwordHash,
            emailVerifiedAt: new Date(),
          },
        }),
      ),
    );
    const senderSession = await newSession(sender.email);
    const recipientSession = await newSession(recipient.email);
    const outsiderSession = await newSession(outsider.email);
    const created = await createDirect(
      senderSession.access,
      recipient.id,
    ).expect(201);
    const {
      data: { id },
    } = created.body as { data: { id: string } };
    const base = `/conversations/${id}`;
    const text = 'account visibility fixture';
    const sent = await sendMessage(
      senderSession.access,
      id,
      randomUUID(),
      text,
    ).expect(201);
    const {
      data: { id: messageId },
    } = sent.body as { data: { id: string } };
    const hide = (access: string, csrf = '1') =>
      request(server)
        .delete(`${base}/messages/${messageId}/me`)
        .set('Cookie', `accessToken=${access}`)
        .set('X-CSRF-Protection', csrf);
    const detail = (access: string) =>
      request(server).get(base).set('Cookie', `accessToken=${access}`);
    const search = (access: string) =>
      request(server)
        .get(`${base}/messages/search`)
        .set('Cookie', `accessToken=${access}`)
        .query({ q: 'visibility fixture' });
    const searchChats = (access: string, q: string) =>
      request(server)
        .get('/conversations')
        .set('Cookie', `accessToken=${access}`)
        .query({ q });

    assert.equal(
      responseData<{ unreadCount: number }>(
        await detail(recipientSession.access).expect(200),
      ).unreadCount,
      1,
    );
    assert.equal(
      responseData<{ items: { id: string }[] }>(
        await searchChats(recipientSession.access, 'sEnDeR').expect(200),
      ).items[0]?.id,
      id,
    );
    assert.equal(
      responseData<{ items: { matchedMessage?: string }[] }>(
        await searchChats(recipientSession.access, 'VISIBILITY').expect(200),
      ).items[0]?.matchedMessage,
      text,
    );
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await searchChats(outsiderSession.access, 'visibility').expect(200),
      ).items,
      [],
    );
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await searchChats(recipientSession.access, '%%').expect(200),
      ).items,
      [],
    );
    await hide(outsiderSession.access).expect(404);
    await hide(recipientSession.access, '').expect(403);
    await Promise.all([
      hide(recipientSession.access).expect(200),
      hide(recipientSession.access).expect(200),
    ]);
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await readMessages(recipientSession.access, id).expect(200),
      ).items,
      [],
    );
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await search(recipientSession.access).expect(200),
      ).items,
      [],
    );
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await searchChats(recipientSession.access, 'visibility').expect(200),
      ).items,
      [],
    );
    const hiddenView = responseData<{
      unreadCount: number;
      lastMessage: unknown;
    }>(await detail(recipientSession.access).expect(200));
    assert.equal(hiddenView.unreadCount, 0);
    assert.equal(hiddenView.lastMessage, null);

    const catchUp = await request(server)
      .get(`${base}/messages?afterSequence=0`)
      .set('Cookie', `accessToken=${recipientSession.access}`)
      .expect(200);
    const catchUpData = responseData<{
      items: unknown[];
      hiddenIds: string[];
      lastSequence: string;
    }>(catchUp);
    assert.deepEqual(catchUpData.items, []);
    assert.deepEqual(catchUpData.hiddenIds, [messageId]);
    assert.equal(catchUpData.lastSequence, '1');
    assert.equal(
      responseData<{ items: { content: string }[] }>(
        await search(senderSession.access).expect(200),
      ).items[0]?.content,
      text,
    );
    assert.equal(
      responseData<{ lastMessage: { id: string } }>(
        await detail(senderSession.access).expect(200),
      ).lastMessage.id,
      messageId,
    );
    await sendMessage(
      senderSession.access,
      id,
      randomUUID(),
      'Newer unrelated message',
    ).expect(201);
    const oldMatch = responseData<{
      items: {
        matchedMessage?: string;
        lastMessage: { content: string | null } | null;
      }[];
    }>(await searchChats(senderSession.access, 'visibility').expect(200))
      .items[0];
    assert.equal(oldMatch?.matchedMessage, text);
    assert.equal(oldMatch?.lastMessage?.content, 'Newer unrelated message');
    await request(server)
      .delete(`${base}/messages/${messageId}`)
      .set('Cookie', `accessToken=${senderSession.access}`)
      .set('X-CSRF-Protection', '1')
      .expect(200);
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await searchChats(senderSession.access, 'visibility').expect(200),
      ).items,
      [],
    );
  });

  void it('archives and deletes a chat per account without removing the other participant history', async () => {
    const sender = await verifiedAccount();
    const recipient = await verifiedAccount();
    const outsider = await verifiedAccount();
    const senderSession = await newSession(sender.email);
    const recipientSession = await newSession(recipient.email);
    const outsiderSession = await newSession(outsider.email);
    const created = await createDirect(
      senderSession.access,
      recipient.id,
    ).expect(201);
    const {
      data: { id },
    } = created.body as { data: { id: string } };
    const before = 'Keep this earlier chat message';
    await sendMessage(senderSession.access, id, randomUUID(), before).expect(
      201,
    );
    await sendMessage(senderSession.access, id, randomUUID(), before).expect(
      201,
    );

    const chats = (access: string, archived = false) =>
      request(server)
        .get('/conversations')
        .set('Cookie', `accessToken=${access}`)
        .query(archived ? { archived: '1' } : {});
    const state = (access: string, action: string) =>
      request(server)
        .patch(`/conversations/${id}/state`)
        .set('Cookie', `accessToken=${access}`)
        .set('X-CSRF-Protection', '1')
        .send({ action });
    const history = async (access: string) =>
      responseData<{ items: { content: string }[] }>(
        await readMessages(access, id).expect(200),
      ).items;
    const archivedUnread = async (access: string) =>
      responseData<{ count: number }>(
        await request(server)
          .get('/conversations/archived/unread-count')
          .set('Cookie', `accessToken=${access}`)
          .expect(200),
      ).count;

    await state(outsiderSession.access, 'archive').expect(404);
    await state(outsiderSession.access, 'delete').expect(404);
    assert.equal(await archivedUnread(recipientSession.access), 0);
    await state(recipientSession.access, 'archive').expect(200);
    assert.equal(await archivedUnread(recipientSession.access), 1);
    assert.equal(await archivedUnread(senderSession.access), 0);
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await chats(recipientSession.access).expect(200),
      ).items,
      [],
    );
    assert.equal(
      responseData<{ items: { id: string }[] }>(
        await chats(recipientSession.access, true).expect(200),
      ).items[0]?.id,
      id,
    );
    assert.equal(
      responseData<{ items: { id: string }[] }>(
        await chats(senderSession.access).expect(200),
      ).items[0]?.id,
      id,
    );
    await request(server)
      .post(`/conversations/${id}/read`)
      .set('Cookie', `accessToken=${recipientSession.access}`)
      .set('X-CSRF-Protection', '1')
      .send({ sequence: '2' })
      .expect(200);
    assert.equal(await archivedUnread(recipientSession.access), 0);
    await sendMessage(senderSession.access, id, randomUUID(), before).expect(
      201,
    );
    assert.equal(await archivedUnread(recipientSession.access), 1);
    await state(recipientSession.access, 'unarchive').expect(200);
    assert.equal(await archivedUnread(recipientSession.access), 0);
    assert.equal((await history(recipientSession.access))[0]?.content, before);

    await state(recipientSession.access, 'delete').expect(200);
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await chats(recipientSession.access).expect(200),
      ).items,
      [],
    );
    assert.deepEqual(
      responseData<{ items: unknown[] }>(
        await chats(recipientSession.access, true).expect(200),
      ).items,
      [],
    );
    assert.deepEqual(await history(recipientSession.access), []);
    assert.equal((await history(senderSession.access))[0]?.content, before);
    const clearedSearch = await request(server)
      .get('/conversations')
      .set('Cookie', `accessToken=${recipientSession.access}`)
      .query({ q: 'earlier chat' })
      .expect(200);
    assert.deepEqual(
      responseData<{ items: unknown[] }>(clearedSearch).items,
      [],
    );

    await sendMessage(
      senderSession.access,
      id,
      randomUUID(),
      'First message after deletion',
    ).expect(201);
    const returned = responseData<{
      items: { id: string; unreadCount: number }[];
    }>(await chats(recipientSession.access).expect(200)).items[0];
    assert.equal(returned?.id, id);
    assert.equal(returned?.unreadCount, 1);
    assert.deepEqual(
      (await history(recipientSession.access)).map(
        ({ content }: { content: string }) => content,
      ),
      ['First message after deletion'],
    );

    await state(recipientSession.access, 'archive').expect(200);
    const active = await createDirect(
      recipientSession.access,
      outsider.id,
    ).expect(201);
    const activeId = (active.body as { data: { id: string } }).data.id;
    await sendMessage(
      outsiderSession.access,
      activeId,
      randomUUID(),
      'Another message after deletion',
    ).expect(201);
    const search = (onlyArchived = false) =>
      request(server)
        .get('/conversations')
        .set('Cookie', `accessToken=${recipientSession.access}`)
        .query({ q: 'after deletion', ...(onlyArchived && { archived: '1' }) });
    const results = responseData<{
      items: { id: string; archived?: boolean }[];
    }>(await search().expect(200)).items;
    assert.deepEqual(
      new Set(results.map(({ id }) => id)),
      new Set([id, activeId]),
    );
    assert.equal(results.find((entry) => entry.id === id)?.archived, true);
    assert.deepEqual(
      responseData<{ items: { id: string }[] }>(
        await search(true).expect(200),
      ).items.map(({ id: resultId }) => resultId),
      [id],
    );
    assert.deepEqual(
      responseData<{ items: { id: string }[] }>(
        await chats(recipientSession.access).expect(200),
      ).items.map(({ id: resultId }) => resultId),
      [activeId],
    );
  });

  void it('archives groups per account and rejects state changes from a stale account view', async () => {
    const creator = await verifiedAccount();
    const member = await verifiedAccount();
    const creatorSession = await newSession(creator.email);
    const memberSession = await newSession(member.email);
    const name = 'Group archive isolation';
    const created = await request(server)
      .post('/conversations/group')
      .set('Cookie', `accessToken=${creatorSession.access}`)
      .set('X-CSRF-Protection', '1')
      .send({ name, memberIds: [member.id] })
      .expect(201);
    const { id } = responseData<{ id: string }>(created);
    const state = (access: string, accountId: string, action: string) =>
      request(server)
        .patch(`/conversations/${id}/state`)
        .set('Cookie', `accessToken=${access}`)
        .set('X-CSRF-Protection', '1')
        .send({ action, accountId });
    const list = async (access: string, query: Record<string, string> = {}) =>
      responseData<{ items: { id: string; archived: boolean }[] }>(
        await request(server)
          .get('/conversations')
          .set('Cookie', `accessToken=${access}`)
          .query(query)
          .expect(200),
      ).items.map(({ id, archived }) => ({ id, archived }));

    await state(creatorSession.access, member.id, 'archive').expect(409);
    assert.deepEqual(await list(creatorSession.access), [
      { id, archived: false },
    ]);
    assert.deepEqual(await list(memberSession.access), [
      { id, archived: false },
    ]);

    await state(memberSession.access, member.id, 'archive').expect(200);
    assert.deepEqual(await list(memberSession.access), []);
    assert.deepEqual(await list(memberSession.access, { archived: '1' }), [
      { id, archived: true },
    ]);
    assert.deepEqual(await list(memberSession.access, { q: name }), [
      { id, archived: true },
    ]);
    assert.deepEqual(await list(creatorSession.access, { q: name }), [
      { id, archived: false },
    ]);
    assert.deepEqual(await list(creatorSession.access, { archived: '1' }), []);

    await state(creatorSession.access, creator.id, 'archive').expect(200);
    await state(memberSession.access, member.id, 'unarchive').expect(200);
    assert.deepEqual(await list(memberSession.access), [
      { id, archived: false },
    ]);
    assert.deepEqual(await list(creatorSession.access, { archived: '1' }), [
      { id, archived: true },
    ]);
  });

  void it('scopes typing and presence to peers and keeps multi-device tracking active', async () => {
    const first = await verifiedAccount();
    const second = await verifiedAccount();
    const outsider = await verifiedAccount();
    const firstSession = await newSession(first.email);
    const secondSession = await newSession(second.email);
    const outsiderSession = await newSession(outsider.email);
    const created = await createDirect(firstSession.access, second.id).expect(
      201,
    );
    const conversationId = (created.body as { data: { id: string } }).data.id;
    const room = { conversationId };
    const sockets: Socket[] = [];

    try {
      const viewer = await connectChat(secondSession.access);
      sockets.push(viewer);
      const outside = await connectChat(outsiderSession.access);
      sockets.push(outside);
      let leakedEvents = 0;
      outside.on('presence:updated', () => leakedEvents++);
      outside.on('typing:updated', () => leakedEvents++);
      const online = nextChatEvent<{ status: string }>(
        viewer,
        'presence:updated',
      );
      const device1 = await connectChat(firstSession.access);
      sockets.push(device1);
      const device2 = await connectChat(firstSession.access);
      sockets.push(device2);
      assert.equal((await online)?.status, 'online');
      assert.equal(
        (await chatAck(outside, 'presence:get', room)).success,
        false,
      );
      assert.equal(
        (await chatAck(outside, 'typing:start', room)).success,
        false,
      );

      // An authorized viewer on the chat list receives typing without joining the thread.
      for (const socket of [device1, device2]) {
        assert.equal(
          (await chatAck(socket, 'conversation:join', room)).success,
          true,
        );
      }
      const starts = nextChatEvent<{ isTyping: boolean }>(
        viewer,
        'typing:updated',
      );
      assert.equal(
        (await chatAck(device1, 'typing:start', room)).success,
        true,
      );
      assert.equal((await starts)?.isTyping, true);
      assert.equal(
        (await chatAck(device2, 'typing:start', room)).success,
        true,
      );
      const stops = nextChatEvent<{ isTyping: boolean }>(
        viewer,
        'typing:updated',
      );
      device1.disconnect();
      const snapshot = await chatAck(viewer, 'presence:get', room);
      assert.ok(snapshot.success);
      assert.equal(snapshot.data?.status, 'online');
      assert.equal((await chatAck(device2, 'typing:stop', room)).success, true);
      assert.equal((await stops)?.isTyping, false);
      const offline = nextChatEvent<{ status: string; lastSeenAt: string }>(
        viewer,
        'presence:updated',
      );
      device2.disconnect();
      const update = await offline;
      assert.equal(update?.status, 'offline');
      assert.ok(update?.lastSeenAt);
      assert.equal(leakedEvents, 0);
      const persisted = await prisma.user.findUniqueOrThrow({
        where: { id: first.id },
      });
      assert.ok(persisted.lastSeenAt);
      await redis.zadd(
        `chat:presence:user:${first.id}`,
        Date.now() - 1000,
        'expired-worker-socket',
      );
      const expired = await chatAck(viewer, 'presence:get', room);
      assert.ok(expired.success);
      assert.equal(expired.data?.status, 'offline');
      const onlineAgain = nextChatEvent<{ status: string }>(
        viewer,
        'presence:updated',
      );
      sockets.push(await connectChat(firstSession.access));
      assert.equal((await onlineAgain).status, 'online');
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });

  void it('passes the P0 release gate from mutual discovery to reconnect and resync', async () => {
    const swagger = await request(server).get('/docs-json').expect(200);
    const { paths } = swagger.body as {
      paths: Record<string, Record<string, unknown>>;
    };
    assert.ok(paths['/users/search']?.get);
    assert.ok(paths['/conversations/direct']?.post);
    assert.ok(paths['/conversations/{conversationId}/messages']?.get);

    const searchTerm = randomUUID().slice(0, 8);
    const alice = await register(`Alice ${searchTerm}`, `${searchTerm}_alice`);
    const bob = await register(`Bob ${searchTerm}`, `${searchTerm}_bob`);
    for (const account of [alice, bob]) {
      await verify(account.id, await deliveredOtp(account.id)).expect(200);
    }
    const outsider = await verifiedAccount();
    const a = await newSession(alice.email);
    const b = await newSession(bob.email);
    const c = await newSession(outsider.email);
    for (const [access, peer] of [
      [a.access, bob.id],
      [b.access, alice.id],
    ]) {
      const search = await request(server)
        .get('/users/search')
        .set('Cookie', `accessToken=${access}`)
        .query({ q: searchTerm })
        .expect(200);
      const { items } = (
        search.body as { data: { items: Array<{ id: string }> } }
      ).data;
      assert.deepEqual(
        items.map(({ id }) => id),
        [peer],
      );
    }

    const created = await createDirect(a.access, bob.id).expect(201);
    const reused = await createDirect(b.access, alice.id).expect(200);
    const { id: conversationId } = (created.body as { data: { id: string } })
      .data;
    assert.equal(
      (reused.body as { data: { id: string } }).data.id,
      conversationId,
    );

    const sockets: Socket[] = [];
    try {
      const open = async (access: string) => {
        const socket = await connectChat(access);
        sockets.push(socket);
        return socket;
      };
      const sender = await open(a.access);
      const [recipient, online] = await Promise.all([
        open(b.access),
        nextChatEvent<{ userId: string; status: string }>(
          sender,
          'presence:updated',
        ),
      ]);
      assert.equal(online.userId, bob.id);
      assert.equal(online.status, 'online');
      const stranger = await open(c.access);
      const room = { conversationId };
      assert.ok((await chatAck(recipient, 'conversation:join', room)).success);
      const denied = await chatAck(stranger, 'conversation:join', room);
      assert.ok(!denied.success);
      assert.equal(denied.code, 'CONVERSATION_NOT_FOUND');
      const outsiderEvents: unknown[] = [];
      stranger.on('message:new', (event: unknown) =>
        outsiderEvents.push(event),
      );

      const send = (content: string) =>
        chatAck(sender, 'message:send', {
          ...room,
          clientMessageId: randomUUID(),
          content,
        });
      const [live, received] = await Promise.all([
        send('Message while online'),
        nextChatEvent(recipient, 'message:new'),
      ]);
      assert.ok(live.success);
      assert.equal(live.data?.sequence, '1');
      assert.deepEqual(received, live.data);
      const history = async (afterSequence?: string) => {
        const response = await readMessages(
          b.access,
          conversationId,
          afterSequence ? { afterSequence } : {},
        ).expect(200);
        return (response.body as { data: { items: unknown[] } }).data.items;
      };
      assert.deepEqual(await history(), [live.data]);

      const offline = nextChatEvent<{ userId: string; status: string }>(
        sender,
        'presence:updated',
      );
      recipient.disconnect();
      const presence = await offline;
      assert.equal(presence.userId, bob.id);
      assert.equal(presence.status, 'offline');
      const missed = await send('Message while offline');
      assert.ok(missed.success);
      assert.equal(missed.data?.sequence, '2');
      const reconnected = await open(b.access);
      assert.ok(
        (await chatAck(reconnected, 'conversation:join', room)).success,
      );
      assert.deepEqual(await history('1'), [missed.data]);
      await readMessages(c.access, conversationId).expect(404);
      assert.deepEqual(outsiderEvents, []);
      assert.equal(await prisma.message.count({ where: room }), 2);
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });

  void it('authenticates chat sockets, authorizes rooms, broadcasts committed messages, and disconnects revoked sessions', async () => {
    const sender = await verifiedAccount();
    const recipient = await verifiedAccount();
    const outsider = await verifiedAccount();
    const senderSession = await newSession(sender.email);
    const recipientSession = await newSession(recipient.email);
    const outsiderSession = await newSession(outsider.email);
    const conversation = await createDirect(
      senderSession.access,
      recipient.id,
    ).expect(201);
    const conversationId = (conversation.body as { data: { id: string } }).data
      .id;
    const sockets: Socket[] = [];

    try {
      await assert.rejects(connectChat());
      await assert.rejects(connectChat('invalid-access-token'));
      await assert.rejects(
        connectChat(senderSession.access, 'http://evil.test'),
      );
      await assert.rejects(connectChat(senderSession.access, ''));

      const senderSocket = await connectChat(senderSession.access);
      sockets.push(senderSocket);
      const senderSecondSocket = await connectChat(senderSession.access);
      sockets.push(senderSecondSocket);
      const recipientSocket = await connectChat(recipientSession.access);
      sockets.push(recipientSocket);
      const outsiderSocket = await connectChat(outsiderSession.access);
      sockets.push(outsiderSocket);

      const senderJoin = await chatAck(senderSocket, 'conversation:join', {
        conversationId,
      });
      assert.deepEqual(senderJoin, { success: true });
      const recipientJoin = await chatAck(
        recipientSocket,
        'conversation:join',
        { conversationId },
      );
      assert.deepEqual(recipientJoin, { success: true });
      const outsiderJoin = await chatAck(outsiderSocket, 'conversation:join', {
        conversationId,
      });
      assert.deepEqual(outsiderJoin, {
        success: false,
        code: 'CONVERSATION_NOT_FOUND',
        message: 'Conversation not found',
      });

      const clientMessageId = randomUUID();
      assert.deepEqual(
        await chatAck(senderSocket, 'message:send', {
          conversationId,
          clientMessageId: randomUUID(),
          content: 'x'.repeat(4001),
        }),
        {
          success: false,
          code: 'INVALID_PAYLOAD',
          message: 'Invalid event payload',
        },
      );
      const forged = await chatAck(senderSocket, 'message:send', {
        conversationId,
        clientMessageId,
        senderId: outsider.id,
        content: 'forged sender',
      });
      assert.deepEqual(forged, {
        success: false,
        code: 'INVALID_PAYLOAD',
        message: 'Invalid event payload',
      });
      assert.equal(
        await prisma.message.count({ where: { conversationId } }),
        0,
      );

      let senderDeliveries = 0;
      let senderSecondDeliveries = 0;
      let recipientDeliveries = 0;
      senderSocket.on('message:new', () => senderDeliveries++);
      senderSecondSocket.on('message:new', () => senderSecondDeliveries++);
      recipientSocket.on('message:new', () => recipientDeliveries++);
      const senderEvent = nextChatEvent(senderSocket, 'message:new');
      const senderSecondEvent = nextChatEvent(
        senderSecondSocket,
        'message:new',
      );
      const recipientEvent = nextChatEvent(recipientSocket, 'message:new');
      const senderConversationUpdate = nextChatEvent(
        senderSocket,
        'conversation:updated',
      );
      const sent = await chatAck(senderSocket, 'message:send', {
        conversationId,
        clientMessageId,
        content: 'real-time hello',
      });
      assert.equal(sent.success, true);
      if (!sent.success) throw new Error('Expected chat send ACK success');
      const persistedMessage = sent.data;
      assert.equal(persistedMessage?.senderId, sender.id);
      assert.equal(persistedMessage?.sequence, '1');
      const events = await Promise.all([
        senderEvent,
        senderSecondEvent,
        recipientEvent,
        senderConversationUpdate,
      ]);
      assert.deepEqual(events[0], persistedMessage);
      assert.deepEqual(events[1], persistedMessage);
      assert.deepEqual(events[2], persistedMessage);
      assert.deepEqual(events[3], {
        conversationId,
        lastMessageAt: persistedMessage?.createdAt,
        lastSequence: '1',
      });
      assert.equal(
        await prisma.message.count({ where: { conversationId } }),
        1,
      );

      const replay = await chatAck(senderSocket, 'message:send', {
        conversationId,
        clientMessageId,
        content: 'real-time hello',
      });
      assert.deepEqual(replay, { success: true, data: persistedMessage });
      await new Promise<void>((resolve) => setTimeout(resolve, 100));
      assert.equal(senderDeliveries, 1);
      assert.equal(senderSecondDeliveries, 1);
      assert.equal(recipientDeliveries, 1);

      const loadDurations: number[] = [];
      const loadStarted = performance.now();
      const concurrentAcks = await Promise.all(
        Array.from({ length: 12 }, async () => {
          const startedAt = performance.now();
          const response = await chatAck(senderSocket, 'message:send', {
            conversationId,
            clientMessageId: randomUUID(),
            content: 'concurrent load probe',
          });
          loadDurations.push(performance.now() - startedAt);
          return response;
        }),
      );
      const loadElapsed = performance.now() - loadStarted;
      assert.ok(concurrentAcks.every((response) => response.success));
      const sortedLatencies = loadDurations.slice().sort((a, b) => a - b);
      const p50 = sortedLatencies[Math.floor(sortedLatencies.length * 0.5)];
      const p95 = sortedLatencies[Math.ceil(sortedLatencies.length * 0.95) - 1];
      process.stdout.write(
        `[chat-load-baseline] 12 concurrent sends: total=${loadElapsed.toFixed(1)}ms p50=${p50?.toFixed(1)}ms p95=${p95?.toFixed(1)}ms\n`,
      );
      const loadMessages = await prisma.message.findMany({
        where: { conversationId },
        orderBy: { sequence: 'asc' },
        select: { sequence: true },
      });
      assert.equal(loadMessages.length, 13);
      assert.deepEqual(
        loadMessages.map(({ sequence }) => sequence),
        Array.from({ length: 13 }, (_, index) => BigInt(index + 1)),
      );

      const finalQuotaSends = await Promise.all(
        Array.from({ length: 16 }, () =>
          chatAck(senderSocket, 'message:send', {
            conversationId,
            clientMessageId: randomUUID(),
            content: 'rate limit boundary probe',
          }),
        ),
      );
      assert.ok(finalQuotaSends.every((response) => response.success));
      assert.deepEqual(
        await chatAck(senderSocket, 'message:send', {
          conversationId,
          clientMessageId: randomUUID(),
          content: 'one beyond quota',
        }),
        {
          success: false,
          code: 'RATE_LIMITED',
          message: 'Too many requests. Try again later.',
        },
      );

      assert.ok(app);
      const messagesService = app.get(MessagesService);
      const messageEvents = app.get(MessageEventsService);
      const rateLimit = app.get(ChatRateLimitService);
      mock.method(rateLimit, 'checkSend', () => Promise.resolve());
      const beforeFailure = await prisma.message.count({
        where: { conversationId },
      });
      const databaseFailure = mock.method(
        messagesService,
        'sendMessage',
        async () => Promise.reject(new Error('simulated database failure')),
      );
      assert.deepEqual(
        await chatAck(senderSecondSocket, 'message:send', {
          conversationId,
          clientMessageId: randomUUID(),
          content: 'must not be committed',
        }),
        {
          success: false,
          code: 'CHAT_UNAVAILABLE',
          message: 'Chat service temporarily unavailable',
        },
      );
      databaseFailure.mock.restore();
      assert.equal(
        await prisma.message.count({ where: { conversationId } }),
        beforeFailure,
      );

      mock.method(messageEvents, 'publish', () => {
        throw new Error('simulated broadcast failure');
      });
      const recoverableMessageId = randomUUID();
      const recoverableAck = await chatAck(senderSecondSocket, 'message:send', {
        conversationId,
        clientMessageId: recoverableMessageId,
        content: 'committed before broadcast failure',
      });
      assert.equal(recoverableAck.success, true);
      assert.equal(
        await prisma.message.count({ where: { conversationId } }),
        beforeFailure + 1,
      );
      assert.deepEqual(
        await chatAck(senderSecondSocket, 'message:send', {
          conversationId,
          clientMessageId: recoverableMessageId,
          content: 'committed before broadcast failure',
        }),
        recoverableAck,
      );
      mock.restoreAll();

      const senderReconnect = nextChatEvent(senderSocket, 'disconnect');
      senderSocket.disconnect();
      assert.equal(await senderReconnect, 'io client disconnect');
      const reconnectedSocket = await connectChat(senderSession.access);
      sockets.push(reconnectedSocket);
      const resynced = await readMessages(
        senderSession.access,
        conversationId,
        { afterSequence: '0', limit: '100' },
      ).expect(200);
      const resyncedMessages = (
        resynced.body as {
          data: { items: Array<{ sequence: string }> };
        }
      ).data.items;
      assert.deepEqual(
        resyncedMessages.map(({ sequence }) => sequence),
        Array.from({ length: 30 }, (_, index) => String(index + 1)),
      );

      const { sub, sid } = jwt.verify<{ sub: string; sid: string }>(
        recipientSession.access,
        { secret: accessSecret },
      );
      const shortLivedAccess = jwt.sign(
        {
          sub,
          sid,
          type: 'access',
          iat: Math.floor(Date.now() / 1000),
          exp: Math.floor(Date.now() / 1000) + 3,
          jti: randomUUID(),
        },
        { secret: accessSecret, algorithm: 'HS256' },
      );
      const expiringSocket = await connectChat(shortLivedAccess);
      sockets.push(expiringSocket);
      assert.equal(
        await nextChatEvent(expiringSocket, 'disconnect'),
        'io server disconnect',
      );

      const senderSecondDisconnect = nextChatEvent(
        senderSecondSocket,
        'disconnect',
      );
      const reconnectedDisconnect = nextChatEvent(
        reconnectedSocket,
        'disconnect',
      );
      await logout(senderSession.access).expect(200);
      assert.equal(await senderSecondDisconnect, 'io server disconnect');
      assert.equal(await reconnectedDisconnect, 'io server disconnect');
      assert.equal(recipientSocket.connected, true);

      const recipientLeave = await chatAck(
        recipientSocket,
        'conversation:leave',
        { conversationId },
      );
      assert.deepEqual(recipientLeave, { success: true });
      assert.equal(recipientSocket.connected, true);

      const recipientSecondSession = await newSession(recipient.email);
      const recipientSecondSocket = await connectChat(
        recipientSecondSession.access,
      );
      sockets.push(recipientSecondSocket);
      const recipientDisconnect = nextChatEvent(recipientSocket, 'disconnect');
      const recipientSecondDisconnect = nextChatEvent(
        recipientSecondSocket,
        'disconnect',
      );
      await logout(recipientSecondSession.access, true).expect(200);
      assert.equal(await recipientDisconnect, 'io server disconnect');
      assert.equal(await recipientSecondDisconnect, 'io server disconnect');
    } finally {
      for (const socket of sockets) socket.disconnect();
    }
  });

  void it('keeps committed messages recoverable when delivery fails or the recipient is offline', async () => {
    const sender = await verifiedAccount();
    const recipient = await verifiedAccount();
    const senderSession = await newSession(sender.email);
    const recipientSession = await newSession(recipient.email);
    const conversation = await createDirect(
      senderSession.access,
      recipient.id,
    ).expect(201);
    const conversationId = (conversation.body as { data: { id: string } }).data
      .id;
    const offlineMessageId = randomUUID();
    await sendMessage(
      senderSession.access,
      conversationId,
      offlineMessageId,
      'sent while recipient was offline',
    ).expect(201);
    const offlineCatchUp = await readMessages(
      recipientSession.access,
      conversationId,
      { afterSequence: '0' },
    ).expect(200);
    assert.deepEqual(
      (
        offlineCatchUp.body as {
          data: { items: Array<{ clientMessageId: string }> };
        }
      ).data.items.map(({ clientMessageId }) => clientMessageId),
      [offlineMessageId],
    );

    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(EmailDeliveryService)
      .useValue({ send: () => undefined })
      .overrideProvider(CloudinaryService)
      .useValue({})
      .compile();
    const restarted = module.createNestApplication({ logger: false });
    try {
      restarted.useGlobalPipes(new ValidationPipe());
      restarted.useGlobalFilters(new HttpExceptionFilter());
      restarted.use(cookieParser());
      await restarted.listen(0);
      const restartedHistory = await request(
        restarted.getHttpServer() as Server,
      )
        .get(`/conversations/${conversationId}/messages`)
        .set('Cookie', `accessToken=${recipientSession.access}`)
        .query({ afterSequence: '0' })
        .expect(200);
      assert.deepEqual(
        (
          restartedHistory.body as {
            data: { items: Array<{ clientMessageId: string }> };
          }
        ).data.items.map(({ clientMessageId }) => clientMessageId),
        [offlineMessageId],
      );
    } finally {
      await restarted.close();
    }
  });

  void it('rotates the refresh token, keeps the original expiry, and revokes on reuse', async () => {
    const { email } = await verifiedAccount();
    const original = await newSession(email);
    const other = await newSession(email);
    await refresh(original.access).expect(401);
    await request(server)
      .post('/auth/refresh')
      .set('Cookie', `refreshToken=${original.refresh}`)
      .expect(403);

    const updated = await refresh(original.refresh)
      .expect(200)
      .expect('Cache-Control', 'no-store');
    assert.deepEqual(updated.body, {
      success: true,
      message: 'Session refreshed',
      data: { expiresIn: 900 },
    });
    const access = readCookie(updated, 'accessToken').value;
    const newRefresh = readCookie(updated, 'refreshToken').value;
    assert.notEqual(access, original.access);
    const originalClaims = jwt.verify<{ sid: string; exp: number }>(
      original.refresh,
      { secret: refreshSecret },
    );
    const newClaims = jwt.verify<{ sid: string; exp: number }>(newRefresh, {
      secret: refreshSecret,
    });
    assert.notEqual(newRefresh, original.refresh);
    assert.equal(newClaims.sid, originalClaims.sid);
    assert.equal(newClaims.exp, originalClaims.exp);
    const session = await prisma.sessions.findUniqueOrThrow({
      where: { id: newClaims.sid },
    });
    assert.equal(
      session.refreshTokenHash,
      createHash('sha256').update(newRefresh).digest('hex'),
    );
    await me(access).expect(200);

    await refresh(original.refresh).expect(401);
    await refresh(newRefresh).expect(401);
    await me(access).expect(401);
    await me(other.access).expect(200);
  });

  void it('allows at most one rotation for concurrent requests with the same token', async () => {
    const { email } = await verifiedAccount();
    const original = await newSession(email);
    const responses = await Promise.all([
      refresh(original.refresh),
      refresh(original.refresh),
    ]);
    assert.deepEqual(responses.map(({ status }) => status).sort(), [200, 401]);
    const success = responses.find(({ status }) => status === 200);
    assert.ok(success);
    await me(readCookie(success, 'accessToken').value).expect(401);
  });

  void it('refreshes through a cookie jar and rejects a session past its database expiry', async () => {
    const { email } = await verifiedAccount();
    const agent = request.agent(server);
    await agent.post('/auth/login').send({ email, password }).expect(200);
    await agent.get('/auth/me').expect(200);

    const renewed = await agent
      .post('/auth/refresh')
      .set('X-CSRF-Protection', '1')
      .expect(200);
    const { sid } = jwt.verify<{ sid: string }>(
      readCookie(renewed, 'refreshToken').value,
      { secret: refreshSecret },
    );
    await prisma.sessions.update({
      where: { id: sid },
      data: { expiresAt: new Date(0) },
    });

    await agent.get('/auth/me').expect(401);
    await agent.post('/auth/refresh').set('X-CSRF-Protection', '1').expect(401);
  });

  void it('revokes a single session on logout and only the current user’s sessions on logout-all', async () => {
    const { id, email } = await verifiedAccount();
    const first = await newSession(email);
    const second = await newSession(email);
    const third = await newSession(email);
    const outsider = await newSession((await verifiedAccount()).email);
    await request(server)
      .post('/auth/logout')
      .set('Cookie', `accessToken=${first.access}`)
      .expect(403);

    const result = await logout(first.access).expect(200);
    for (const [name, path] of [
      ['accessToken', '/'],
      ['refreshToken', '/auth/refresh'],
    ]) {
      const { value, attributes } = readCookie(result, name);
      assert.equal(value, '');
      assert.ok(attributes.includes(`Path=${path}`));
      assert.ok(attributes.includes('Expires=Thu, 01 Jan 1970 00:00:00 GMT'));
    }
    await me(first.access).expect(401);
    await refresh(first.refresh).expect(401);
    await me(second.access).expect(200);

    const allResult = await logout(second.access, true).expect(200);
    assert.equal(readCookie(allResult, 'accessToken').value, '');
    assert.equal(readCookie(allResult, 'refreshToken').value, '');
    assert.equal(await prisma.sessions.count({ where: { userId: id } }), 0);
    await me(third.access).expect(401);
    await refresh(third.refresh).expect(401);
    await me(outsider.access).expect(200);
  });
  const googleCallback = (authorization: URL, cookie: string) =>
    request(server)
      .get('/auth/google/callback')
      .set('Cookie', cookie)
      .query({
        code: 'e2e-code',
        state: authorization.searchParams.get('state'),
      });

  const googleProvider = (
    authorization: URL,
    email: string,
    sub: string,
    options: { nonce?: string; verified?: boolean } = {},
  ) => {
    const exchange = mock.method(
      OAuth2Client.prototype,
      'getToken',
      (input: { code: string; codeVerifier: string }) => {
        assert.equal(input.code, 'e2e-code');
        assert.equal(
          createHash('sha256').update(input.codeVerifier).digest('base64url'),
          authorization.searchParams.get('code_challenge'),
        );
        return Promise.resolve({ tokens: { id_token: 'e2e-id-token' } });
      },
    );
    mock.method(
      OAuth2Client.prototype,
      'verifyIdToken',
      (input: { idToken: string; audience: string }) => {
        assert.equal(input.idToken, 'e2e-id-token');
        assert.equal(input.audience, 'chatly-e2e.apps.googleusercontent.com');
        return Promise.resolve({
          getPayload: () => ({
            sub,
            email,
            name: 'Google test',
            email_verified: options.verified ?? true,
            nonce: options.nonce ?? authorization.searchParams.get('nonce'),
          }),
        });
      },
    );
    return exchange;
  };

  const beginGoogle = async () => {
    const result = await request(server).get('/auth/google').expect(302);
    return {
      authorization: new URL(String(result.headers.location)),
      cookie: `googleFlow=${readCookie(result, 'googleFlow').value}`,
    };
  };

  void it('keeps an issued Google callback usable when new starts are throttled', async () => {
    assert.ok(app);
    const { authorization, cookie } = await beginGoogle();
    const limiter = app.get(AuthRateLimitService);
    mock.method(limiter, 'checkGoogleStart', () =>
      Promise.reject(new HttpException('Too many requests', 429)),
    );
    const start = mock.method(app.get(GoogleAuthService), 'start');
    await request(server).get('/auth/google').expect(429);
    assert.equal(start.mock.callCount(), 0);
    googleProvider(authorization, `${randomUUID()}@gmail.com`, randomUUID());
    await googleCallback(authorization, cookie).expect(302);
  });

  void it('creates Google-only users, issues app cookies and reuses identity by sub', async () => {
    const { authorization, cookie } = await beginGoogle();
    assert.equal(authorization.origin, 'https://accounts.google.com');
    assert.equal(
      authorization.searchParams.get('code_challenge_method'),
      'S256',
    );
    assert.equal(
      authorization.searchParams.get('redirect_uri'),
      'http://localhost:4002/auth/google/callback',
    );
    const email = `${randomUUID()}@gmail.com`;
    const sub = randomUUID();
    googleProvider(authorization, email, sub);
    const first = await googleCallback(authorization, cookie).expect(302);
    assert.equal(first.headers.location, `${frontendOrigin}/chats`);
    assert.equal(first.headers['referrer-policy'], 'no-referrer');
    const signedIn = await me(readCookie(first, 'accessToken').value).expect(
      200,
    );
    const user = await prisma.user.findUniqueOrThrow({ where: { email } });
    assert.equal(user.password, null);
    assert.match(user.username, /^user_[a-f0-9]{32}$/);
    assert.ok(user.emailVerifiedAt);
    assert.equal((signedIn.body as { data: { id: string } }).data.id, user.id);
    await refresh(readCookie(first, 'refreshToken').value).expect(200);
    await googleCallback(authorization, cookie).expect(401);

    mock.restoreAll();
    const second = await beginGoogle();
    googleProvider(second.authorization, `${randomUUID()}@gmail.com`, sub);
    const returning = await googleCallback(
      second.authorization,
      second.cookie,
    ).expect(302);
    const profile = await me(readCookie(returning, 'accessToken').value).expect(
      200,
    );
    assert.equal((profile.body as { data: { id: string } }).data.id, user.id);
    assert.equal(
      (profile.body as { data: { username: string } }).data.username,
      user.username,
    );
  });

  void it('checks browser state before exchanging the code and rejects an invalid nonce', async () => {
    const { authorization, cookie } = await beginGoogle();
    const exchange = googleProvider(
      authorization,
      `${randomUUID()}@gmail.com`,
      randomUUID(),
      {
        nonce: 'incorrect-nonce',
      },
    );
    await googleCallback(authorization, '').expect(401);
    await request(server)
      .get('/auth/google/callback')
      .set('Cookie', cookie)
      .query({ code: 'e2e-code', state: 'incorrect-state' })
      .expect(401);
    assert.equal(exchange.mock.callCount(), 0);
    await googleCallback(authorization, cookie).expect(401);
    await googleCallback(authorization, cookie).expect(401);
    assert.equal(exchange.mock.callCount(), 1);
  });

  void it('requires explicit linking with the local password and the initiating session', async () => {
    const { email, id } = await verifiedAccount();
    const { access } = await newSession(email);
    const sub = randomUUID();
    const first = await beginGoogle();
    googleProvider(first.authorization, email, sub);
    await googleCallback(first.authorization, first.cookie).expect(409);
    assert.equal(
      await prisma.oAuthAccounts.count({ where: { userId: id } }),
      0,
    );
    const localCookie = `accessToken=${access}`;
    const googleStatus = () =>
      request(server).get('/auth/google/status').set('Cookie', localCookie);
    await request(server).get('/auth/google/status').expect(401);
    await googleStatus().expect(200, {
      success: true,
      data: { linked: false, hasPassword: true },
    });
    const startLink = (candidate: string, csrf: string) =>
      request(server)
        .post('/auth/google/link')
        .set('X-CSRF-Protection', csrf)
        .set('Cookie', localCookie)
        .send({ password: candidate });
    await startLink(password, '0').expect(403);
    await startLink('wrong-password', '1').expect(401);
    const abandoned = await startLink(password, '1').expect(201);
    await googleCallback(
      new URL(
        (abandoned.body as { data: { authorizationUrl: string } }).data
          .authorizationUrl,
      ),
      `googleFlow=${readCookie(abandoned, 'googleFlow').value}`,
    ).expect(401);

    const linking = await startLink(password, '1').expect(201);
    const authorization = new URL(
      (linking.body as { data: { authorizationUrl: string } }).data
        .authorizationUrl,
    );
    mock.restoreAll();
    googleProvider(authorization, email, sub);
    const result = await googleCallback(
      authorization,
      `${localCookie}; googleFlow=${readCookie(linking, 'googleFlow').value}`,
    ).expect(302);
    assert.equal(readCookie(result, 'googleFlow').value, '');
    assert.equal(result.headers.location, `${frontendOrigin}/profile`);
    await googleStatus().expect(200, {
      success: true,
      data: { linked: true, hasPassword: true },
    });
    const linked = await prisma.oAuthAccounts.findFirstOrThrow({
      where: { userId: id },
    });
    assert.equal(linked.providerAccountId, sub);
    mock.restoreAll();
    const later = await beginGoogle();
    googleProvider(later.authorization, email, sub);
    const signedIn = await googleCallback(
      later.authorization,
      later.cookie,
    ).expect(302);
    const profile = await me(readCookie(signedIn, 'accessToken').value).expect(
      200,
    );
    assert.equal((profile.body as { data: { id: string } }).data.id, id);
  });
});

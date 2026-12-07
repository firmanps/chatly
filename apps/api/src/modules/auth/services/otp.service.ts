import {
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomUUID } from 'node:crypto';
import { RedisService } from '../../../infrastructure/redis/redis.service';

@Injectable()
export class OtpService {
  private readonly secret: string;
  private readonly expiresIn: number;
  private readonly maxAttempts: number;
  private readonly resendCooldown: number;
  private readonly maxResends: number;

  constructor(
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {
    this.secret = this.configService.getOrThrow<string>('OTP_SECRET');
    if (
      this.configService.get('NODE_ENV') === 'production' &&
      Buffer.byteLength(this.secret.trim()) < 32
    ) {
      throw new Error('OTP_SECRET must be at least 32 bytes in production');
    }

    this.expiresIn = Number(this.configService.getOrThrow('OTP_EXPIRES_IN'));

    this.maxAttempts = Number(
      this.configService.getOrThrow('OTP_MAX_ATTEMPTS'),
    );

    if (
      !Number.isSafeInteger(this.expiresIn) ||
      this.expiresIn <= 0 ||
      !Number.isSafeInteger(this.maxAttempts) ||
      this.maxAttempts <= 0
    ) {
      throw new Error('Invalid OTP configuration');
    }

    this.resendCooldown = Number(
      this.configService.getOrThrow('OTP_RESEND_COOLDOWN'),
    );

    this.maxResends = Number(this.configService.getOrThrow('OTP_MAX_RESENDS'));

    if (
      !Number.isSafeInteger(this.resendCooldown) ||
      this.resendCooldown <= 0 ||
      !Number.isSafeInteger(this.maxResends) ||
      this.maxResends <= 0
    ) {
      throw new Error('Invalid OTP resend configuration');
    }
  }

  private getKey(registrationId: string): string {
    return `auth:otp:register:${registrationId}`;
  }

  private hashOtp(registrationId: string, otp: string): string {
    return createHmac('sha256', this.secret)
      .update(`register:${registrationId}:${otp}`)
      .digest('hex');
  }

  async createForJob(
    registrationId: string,
    jobId: string,
    jobTimestamp: number,
  ): Promise<string | null> {
    const digest = createHmac('sha256', this.secret)
      .update(`generate:register:${registrationId}:${jobId}`)
      .digest('hex');

    const otp = (parseInt(digest.slice(0, 12), 16) % 1000000)
      .toString()
      .padStart(6, '0');

    const hash = this.hashOtp(registrationId, otp);

    const ttl = Math.floor(
      (jobTimestamp + this.expiresIn * 1000 - Date.now()) / 1000,
    );

    if (ttl <= 0) {
      return null;
    }

    const script = `
    local activeJob = redis.call('GET', KEYS[4])

    if activeJob ~= ARGV[4] then
      return 0
    end

    local remaining = redis.call('TTL', KEYS[3])

    if remaining <= 0 then
      return 0
    end

    local raw = redis.call('GET', KEYS[1])

    if raw then
      local data = cjson.decode(raw)

      if data.hash == ARGV[1]
        and not data.verified
        and data.attempts < tonumber(ARGV[3]) then
        return 1
      end

      return 0
    end

    if redis.call('EXISTS', KEYS[2]) == 1 then
      return 0
    end

    local ttl = math.min(
      remaining, tonumber(ARGV[2])
    )

    redis.call(
      'SET',
      KEYS[1],
      cjson.encode({
        hash = ARGV[1],
        attempts = 0
      }),
      'EX',
      ttl
    )

    redis.call(
      'SET', KEYS[2], '1',
      'EX', remaining
    )

    return 1
  `;

    const result = await this.redisService
      .getClient()
      .eval(
        script,
        4,
        this.getKey(registrationId),
        `auth:otp:issued:${registrationId}:${jobId}`,
        `auth:register:${registrationId}`,
        `auth:otp:active-job:${registrationId}`,
        hash,
        ttl.toString(),
        this.maxAttempts.toString(),
        jobId,
      );

    return result === 1 ? otp : null;
  }

  async initializeDelivery(registrationId: string): Promise<void> {
    const redis = this.redisService.getClient();

    const ttl = await redis.ttl(`auth:register:${registrationId}`);

    if (ttl <= 0) {
      throw new GoneException('Registration expired');
    }

    await redis
      .multi()
      .set(`auth:otp:active-job:${registrationId}`, registrationId, 'EX', ttl)
      .set(
        `auth:otp:cooldown:${registrationId}`,
        '1',
        'EX',
        this.resendCooldown,
      )
      .exec();
  }

  async prepareResend(registrationId: string) {
    const jobId = randomUUID();

    const script = `
    local ttl = redis.call('TTL', KEYS[1])

    if ttl <= 0 then
      return -1
    end

    local raw = redis.call('GET', KEYS[2])

    if raw and cjson.decode(raw).verified then
      return -4
    end

    if redis.call('EXISTS', KEYS[3]) == 1 then
      return -2
    end

    local count = tonumber(
      redis.call('GET', KEYS[4]) or '0'
    )

    if count >= tonumber(ARGV[1]) then
      return -3
    end

    -- Capture the previous expiration as an absolute time for rollback.
    local now = redis.call('TIME')
    local otpExpiresAt = now[1] * 1000 + math.floor(now[2] / 1000)
      + redis.call('PTTL', KEYS[2])
    local previous = cjson.encode({
      jobId = redis.call('GET', KEYS[5]),
      otp = raw,
      otpExpiresAt = otpExpiresAt,
      resendCount = count
    })

    redis.call(
      'SET', KEYS[3], '1',
      'EX', math.min(ttl, tonumber(ARGV[2]))
    )

    redis.call(
      'SET', KEYS[4], count + 1,
      'EX', ttl
    )

    redis.call(
      'SET', KEYS[5], ARGV[3],
      'EX', ttl
    )

    redis.call('DEL', KEYS[2])

    return previous
  `;

    const result = await this.redisService
      .getClient()
      .eval(
        script,
        5,
        `auth:register:${registrationId}`,
        this.getKey(registrationId),
        `auth:otp:cooldown:${registrationId}`,
        `auth:otp:resend-count:${registrationId}`,
        `auth:otp:active-job:${registrationId}`,
        this.maxResends.toString(),
        this.resendCooldown.toString(),
        jobId,
      );

    switch (result) {
      case -1:
        throw new GoneException('Registration expired. Please register again');

      case -2:
        throw new HttpException(
          'Please wait before requesting another OTP',
          HttpStatus.TOO_MANY_REQUESTS,
        );

      case -3:
        throw new HttpException(
          'Maximum OTP resend limit reached',
          HttpStatus.TOO_MANY_REQUESTS,
        );

      case -4:
        throw new ConflictException('OTP already verified');

      default:
        if (typeof result !== 'string') {
          throw new Error('Failed to prepare OTP resend');
        }
        return { jobId, previousState: result };
    }
  }

  async rollbackResend(
    registrationId: string,
    { jobId, previousState }: Awaited<ReturnType<OtpService['prepareResend']>>,
  ): Promise<void> {
    const script = `
    -- Do not overwrite a later resend or a job already issued by the worker.
    if redis.call('GET', KEYS[5]) ~= ARGV[1]
      or redis.call('EXISTS', KEYS[6]) == 1 then
      return
    end

    local ttl = redis.call('PTTL', KEYS[1])
    if ttl <= 0 then
      return
    end

    local previous = cjson.decode(ARGV[2])
    redis.call('DEL', KEYS[3])
    if previous.resendCount > 0 then
      redis.call('SET', KEYS[4], previous.resendCount, 'PX', ttl)
    else
      redis.call('DEL', KEYS[4])
    end

    if previous.jobId then
      redis.call('SET', KEYS[5], previous.jobId, 'PX', ttl)
    else
      redis.call('DEL', KEYS[5])
    end

    local now = redis.call('TIME')
    local otpTtl = previous.otpExpiresAt - now[1] * 1000 - math.floor(now[2] / 1000)
    if previous.otp and otpTtl > 0 then
      redis.call('SET', KEYS[2], previous.otp, 'PX', math.min(ttl, otpTtl))
    end
  `;

    await this.redisService
      .getClient()
      .eval(
        script,
        6,
        `auth:register:${registrationId}`,
        this.getKey(registrationId),
        `auth:otp:cooldown:${registrationId}`,
        `auth:otp:resend-count:${registrationId}`,
        `auth:otp:active-job:${registrationId}`,
        `auth:otp:issued:${registrationId}:${jobId}`,
        jobId,
        previousState,
      );
  }

  async verify(registrationId: string, otp: string): Promise<boolean> {
    if (!/^\d{6}$/.test(otp)) {
      return false;
    }

    const hash = this.hashOtp(registrationId, otp);

    const script = `
    local raw = redis.call('GET', KEYS[1])

    if not raw then
      return 0
    end

    local data = cjson.decode(raw)

    if data.attempts >= tonumber(ARGV[2]) then
      return 0
    end

    if data.hash == ARGV[1] then
      data.verified = true

      redis.call(
        'SET',
        KEYS[1],
        cjson.encode(data),
        'KEEPTTL'
      )

      return 1
    end

    data.attempts = data.attempts + 1

    redis.call(
      'SET',
      KEYS[1],
      cjson.encode(data),
      'KEEPTTL'
    )

    return 0
  `;

    const result = await this.redisService
      .getClient()
      .eval(
        script,
        1,
        this.getKey(registrationId),
        hash,
        this.maxAttempts.toString(),
      );

    return result === 1;
  }
}

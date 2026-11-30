import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHmac, randomInt } from 'node:crypto';
import { RedisService } from '../../../infrastructure/redis/redis.service';

@Injectable()
export class OtpService {
  private readonly secret: string;
  private readonly expiresIn: number;
  private readonly maxAttempts: number;

  constructor(
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {
    this.secret = this.configService.getOrThrow<string>('OTP_SECRET');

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
  }

  private getKey(registrationId: string): string {
    return `auth:otp:register:${registrationId}`;
  }

  private generateOtp(): string {
    return randomInt(0, 1000000).toString().padStart(6, '0');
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

    local ttl = math.min(remaining, tonumber(ARGV[2]))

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

    redis.call('SET', KEYS[2], '1', 'EX', ttl)

    return 1
  `;

    const result = await this.redisService
      .getClient()
      .eval(
        script,
        3,
        this.getKey(registrationId),
        `auth:otp:issued:${registrationId}:${jobId}`,
        `auth:register:${registrationId}`,
        hash,
        ttl.toString(),
        this.maxAttempts.toString(),
      );

    return result === 1 ? otp : null;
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

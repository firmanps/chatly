import { ConflictException, Injectable } from '@nestjs/common';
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

  async create(registrationId: string): Promise<string> {
    const otp = this.generateOtp();
    const hash = this.hashOtp(registrationId, otp);

    const result = await this.redisService.getClient().set(
      this.getKey(registrationId),
      JSON.stringify({
        hash,
        attempts: 0,
      }),
      'EX',
      this.expiresIn,
      'NX',
    );

    if (result !== 'OK') {
      throw new ConflictException('OTP already exists');
    }

    return otp;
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
        redis.call('DEL', KEYS[1])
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

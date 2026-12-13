import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { RedisService } from '../../../infrastructure/redis/redis.service';
import { PendingRegistration } from '../interfaces/pending-registration.interface';

@Injectable()
export class PendingRegistrationService {
  private readonly expiresIn: number;

  constructor(
    private readonly redisService: RedisService,
    private readonly configService: ConfigService,
  ) {
    this.expiresIn = Number(
      this.configService.getOrThrow('REGISTRATION_EXPIRES_IN'),
    );

    if (!Number.isSafeInteger(this.expiresIn) || this.expiresIn <= 0) {
      throw new Error('Invalid registration expiration');
    }
  }

  private getKey(registrationId: string): string {
    return `auth:register:${registrationId}`;
  }

  async create(data: PendingRegistration): Promise<string> {
    const registrationId = randomUUID();

    await this.redisService.set(
      this.getKey(registrationId),
      JSON.stringify(data),
      this.expiresIn,
    );

    return registrationId;
  }

  async findById(registrationId: string): Promise<PendingRegistration | null> {
    const data = await this.redisService.get(this.getKey(registrationId));

    if (!data) {
      return null;
    }

    return JSON.parse(data) as PendingRegistration;
  }

  async delete(registrationId: string): Promise<void> {
    await this.redisService.del(this.getKey(registrationId));
  }

  async ttl(registrationId: string): Promise<number> {
    return this.redisService.ttl(this.getKey(registrationId));
  }
}

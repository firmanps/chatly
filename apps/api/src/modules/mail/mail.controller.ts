import {
  Controller,
  NotFoundException,
  Post,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailService } from './mail.service';

@Controller('mail')
export class MailController {
  constructor(
    private readonly mailService: MailService,
    private readonly configService: ConfigService,
  ) {}

  // @Post('test')
  // async testEmail() {
  //   if (this.configService.get('NODE_ENV') !== 'development') {
  //     throw new NotFoundException();
  //   }

  //   const to = this.configService.get<string>('MAIL_TEST_TO')?.trim();
  //   if (!to) {
  //     throw new ServiceUnavailableException('MAIL_TEST_TO is not configured');
  //   }

  //   return this.mailService.sendEmail({
  //     to,
  //     subject: 'Test Email BullMQ',
  //     html: '<h1>Email sent successfully!</h1>',
  //   });
  // }
}

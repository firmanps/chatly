import { Global, Module } from '@nestjs/common';

@Global()
@Module({
  imports: [],
  controllers: [],
  providers: [PrismaModule],
  exports: [PrismaModule],
})
export class PrismaModule {}

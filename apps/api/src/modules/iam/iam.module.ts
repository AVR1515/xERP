import { Module, OnModuleInit } from '@nestjs/common';
import { APP_GUARD, DiscoveryModule } from '@nestjs/core';
import { AuthGuard } from './auth.guard';
import { AuthController, IamController } from './iam.controller';
import { IamService } from './iam.service';
import { ALL_PERMISSION_CODES } from './permissions';

@Module({
  imports: [DiscoveryModule],
  controllers: [AuthController, IamController],
  providers: [IamService, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [IamService],
})
export class IamModule implements OnModuleInit {
  constructor(private readonly iam: IamService) {}
  async onModuleInit() {
    await this.iam.bootstrap(ALL_PERMISSION_CODES);
  }
}

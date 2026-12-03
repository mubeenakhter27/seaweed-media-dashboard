import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DashboardAuthGuard } from './dashboard-auth.guard';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, DashboardAuthGuard],
  exports: [AuthService, DashboardAuthGuard],
})
export class AuthModule {}

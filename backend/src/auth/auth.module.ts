import { Global, Module } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { DashboardAuthGuard } from './dashboard-auth.guard';
import { UploadAuthGuard } from '../videos/ml-token.guard';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, DashboardAuthGuard, UploadAuthGuard],
  exports: [AuthService, DashboardAuthGuard, UploadAuthGuard],
})
export class AuthModule {}

import { Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { MaintenanceService } from './maintenance.service';
import { BackupService } from '../backup/backup.service';
import { Roles } from '../tenancy/principal';

@ApiTags('admin')
@ApiCookieAuth('dashboard')
@Controller('admin')
@UseGuards(DashboardAuthGuard)
@Roles('superadmin')
export class AdminController {
  constructor(
    private readonly maintenance: MaintenanceService,
    private readonly backup: BackupService,
  ) {}

  @Get('jobs')
  @ApiOperation({ summary: 'List background jobs, schedules and next run time' })
  jobs() {
    return this.maintenance.list();
  }

  @Post('jobs/:name/run')
  @ApiOperation({ summary: 'Run a background job now (e.g. backup, orphans, retention)' })
  run(@Param('name') name: string) {
    return this.maintenance.runNow(name);
  }

  @Get('backups')
  @ApiOperation({ summary: 'List stored MongoDB backups' })
  backups() {
    return this.backup.list();
  }
}

import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  MinLength,
} from 'class-validator';
import { DashboardAuthGuard } from '../auth/dashboard-auth.guard';
import { CurrentUser, Principal, Roles } from './principal';
import { PrefixesService } from './prefixes.service';
import { UsersService } from './users.service';
import { TokensService } from './tokens.service';
import type { Role } from './schemas/tenancy.schemas';

// ---------------------------------------------------------------- DTOs

export class CreatePrefixDto {
  /** Folder name in the bucket: lower-case letters, digits, "-" or "_". */
  @IsString()
  @MinLength(2)
  @MaxLength(63)
  name: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class UpdatePrefixDto {
  @IsOptional()
  @IsString()
  @MaxLength(120)
  displayName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;
}

export class CreateUserDto {
  @IsString()
  @MinLength(3)
  @MaxLength(64)
  username: string;

  @IsString()
  @MinLength(8)
  @MaxLength(200)
  password: string;

  /** admin | user (admins can only create "user"). */
  @IsIn(['admin', 'user'])
  role: Role;

  /** Folder. Required for the super admin; admins always create in their own folder. */
  @IsOptional()
  @IsString()
  prefix?: string;
}

export class UpdateUserDto {
  @IsOptional()
  @IsString()
  @MinLength(8)
  @MaxLength(200)
  password?: string;

  @IsOptional()
  @IsBoolean()
  disabled?: boolean;

  @IsOptional()
  @IsIn(['admin', 'user'])
  role?: Role;

  @IsOptional()
  @IsString()
  prefix?: string;
}

export class CreateTokenDto {
  @IsString()
  prefix: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  name?: string;
}

// ---------------------------------------------------------------- controllers

@ApiTags('folders')
@ApiCookieAuth('dashboard')
@Controller('prefixes')
@UseGuards(DashboardAuthGuard)
export class PrefixesController {
  constructor(private readonly prefixes: PrefixesService) {}

  @Get()
  @ApiOperation({ summary: 'Folders you can see, with counts (super admin: all)' })
  list(@CurrentUser() user: Principal) {
    return this.prefixes.list(user);
  }

  @Post()
  @Roles('superadmin')
  @ApiOperation({ summary: 'Create a client folder (super admin)' })
  create(@CurrentUser() user: Principal, @Body() dto: CreatePrefixDto) {
    return this.prefixes.create(user, dto);
  }

  @Patch(':name')
  @Roles('superadmin')
  update(@Param('name') name: string, @Body() dto: UpdatePrefixDto) {
    return this.prefixes.update(name, dto);
  }

  @Delete(':name')
  @Roles('superadmin')
  @ApiOperation({ summary: 'Delete an EMPTY folder (super admin)' })
  remove(@Param('name') name: string) {
    return this.prefixes.remove(name);
  }
}

@ApiTags('users')
@ApiCookieAuth('dashboard')
@Controller('users')
@UseGuards(DashboardAuthGuard)
@Roles('superadmin', 'admin')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @ApiOperation({ summary: 'Users you manage (super admin: all, optional ?prefix=; admin: own folder)' })
  list(@CurrentUser() user: Principal, @Query('prefix') prefix?: string) {
    return this.users.list(user, prefix);
  }

  @Post()
  @ApiOperation({ summary: 'Create a user (super admin: admin/user in any folder; admin: user in own folder)' })
  create(@CurrentUser() user: Principal, @Body() dto: CreateUserDto) {
    return this.users.create(user, dto);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Reset password, disable/enable; super admin can also change role/folder' })
  update(@CurrentUser() user: Principal, @Param('id') id: string, @Body() dto: UpdateUserDto) {
    return this.users.update(user, id, dto);
  }

  @Delete(':id')
  remove(@CurrentUser() user: Principal, @Param('id') id: string) {
    return this.users.remove(user, id);
  }
}

@ApiTags('ml-tokens')
@ApiCookieAuth('dashboard')
@Controller('tokens')
@UseGuards(DashboardAuthGuard)
@Roles('superadmin', 'admin')
export class TokensController {
  constructor(private readonly tokens: TokensService) {}

  @Get()
  @ApiOperation({ summary: 'ML upload tokens (super admin: all, optional ?prefix=; admin: own folder)' })
  list(@CurrentUser() user: Principal, @Query('prefix') prefix?: string) {
    return this.tokens.list(user, prefix);
  }

  @Get(':id/reveal')
  @ApiOperation({ summary: 'Show the full token so it can be copied' })
  reveal(@CurrentUser() user: Principal, @Param('id') id: string) {
    return this.tokens.reveal(user, id);
  }

  @Post()
  @Roles('superadmin')
  @ApiOperation({ summary: 'Create an ML upload token for a folder (super admin)' })
  create(@CurrentUser() user: Principal, @Body() dto: CreateTokenDto) {
    return this.tokens.create(user, dto);
  }

  @Delete(':id')
  @Roles('superadmin')
  @ApiOperation({ summary: 'Revoke a token (stops working within ~30s on all replicas)' })
  revoke(@Param('id') id: string) {
    return this.tokens.revoke(id);
  }
}

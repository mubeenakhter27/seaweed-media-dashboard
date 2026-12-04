import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ImageRecord, ImageRecordSchema } from '../images/schemas/image.schema';
import { VideoRecord, VideoRecordSchema } from '../videos/schemas/video.schema';
import {
  ApiTokenRecord,
  ApiTokenSchema,
  PrefixRecord,
  PrefixSchema,
  UserRecord,
  UserSchema,
} from './schemas/tenancy.schemas';
import { PrefixesService } from './prefixes.service';
import { UsersService } from './users.service';
import { TokensService } from './tokens.service';
import { TenancyBootstrapService } from './tenancy-bootstrap.service';
import {
  PrefixesController,
  TokensController,
  UsersController,
} from './tenancy.controllers';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: PrefixRecord.name, schema: PrefixSchema },
      { name: UserRecord.name, schema: UserSchema },
      { name: ApiTokenRecord.name, schema: ApiTokenSchema },
      { name: VideoRecord.name, schema: VideoRecordSchema },
      { name: ImageRecord.name, schema: ImageRecordSchema },
    ]),
  ],
  controllers: [PrefixesController, UsersController, TokensController],
  providers: [PrefixesService, UsersService, TokensService, TenancyBootstrapService],
  exports: [PrefixesService, UsersService, TokensService, TenancyBootstrapService],
})
export class TenancyModule {}

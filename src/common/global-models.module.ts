import { Global, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { User, UserSchema } from '../app/users/schemas/user.schema';
import { Admin, AdminSchema } from '../app/admin/schemas/admin.schema';

@Global()
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: User.name, schema: UserSchema },
      { name: Admin.name, schema: AdminSchema },
    ]),
  ],
  exports: [MongooseModule],
})
export class GlobalModelsModule {}

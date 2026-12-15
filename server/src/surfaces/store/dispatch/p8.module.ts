import { Module } from '@nestjs/common';
import { DispatchModule } from '../../../modules/dispatch/dispatch.module.js';
import { IdentityModule } from '../../../modules/identity/identity.module.js';
import { PLATFORM_DATABASE } from '../../../platform/contracts/runtime.js';
import type { DatabaseHandle } from '../../../platform/database/database.js';
import {
  IDENTITY_ACCESS,
  type IdentityAccess,
} from '../../../modules/identity/contracts/identity.js';
import { StoreScopeGuard } from '../scope.js';
import { StoreDeliveryReturnsController } from './returns.controller.js';
import { StoreCashController } from './cash.controller.js';
import { RidersModule } from '../../../modules/riders/riders.module.js';
@Module({
  imports: [IdentityModule, DispatchModule, RidersModule],
  controllers: [StoreDeliveryReturnsController, StoreCashController],
  providers: [
    {
      provide: StoreScopeGuard,
      inject: [PLATFORM_DATABASE, IDENTITY_ACCESS],
      useFactory: (handle: DatabaseHandle, access: IdentityAccess) =>
        new StoreScopeGuard(handle.db, access),
    },
  ],
})
export class StoreDispatchSurfaceModule {}

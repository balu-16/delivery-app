import { Module } from '@nestjs/common';
import { IdentityModule } from '../../../modules/identity/identity.module.js';
import { PickingModule } from '../../../modules/picking/picking.module.js';
import { InventoryModule } from '../../../modules/inventory/inventory.module.js';
import { PLATFORM_DATABASE } from '../../../platform/contracts/runtime.js';
import type { DatabaseHandle } from '../../../platform/database/database.js';
import {
  IDENTITY_ACCESS,
  type IdentityAccess,
} from '../../../modules/identity/contracts/identity.js';
import { StoreScopeGuard } from '../scope.js';
import { StorePickTasksController } from './pick-tasks.controller.js';
import { StoreOrderFulfillmentController } from './orders.controller.js';

/** P7 store fulfillment surface: pick tasks, packing, handover and returns QC. */
@Module({
  imports: [IdentityModule, PickingModule, InventoryModule],
  controllers: [StorePickTasksController, StoreOrderFulfillmentController],
  providers: [
    {
      provide: StoreScopeGuard,
      inject: [PLATFORM_DATABASE, IDENTITY_ACCESS],
      useFactory: (handle: DatabaseHandle, access: IdentityAccess) =>
        new StoreScopeGuard(handle.db, access),
    },
  ],
})
export class StorePickingSurfaceModule {}

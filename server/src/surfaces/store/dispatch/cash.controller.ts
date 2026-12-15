import {
  Controller,
  Post,
  Body,
  Headers,
  Inject,
  UseGuards,
  UseInterceptors,
  HttpException,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiHeader } from '@nestjs/swagger';
import { IsUUID, Matches } from 'class-validator';
import { createHash } from 'node:crypto';
import { RIDER_CASH, type RiderCash } from '../../../modules/riders/contracts/riders.js';
import { AuthPolicy, CurrentPrincipal } from '../../../modules/identity/contracts/http.js';
import { IdentityGuard } from '../../../modules/identity/contracts/identity-guard.js';
import type { Principal } from '../../../modules/identity/contracts/identity.js';
import { DomainErrorInterceptor } from '../../domain-errors.js';
import { StoreScopeGuard } from '../scope.js';
class DepositDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() storeId!: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() riderId!: string;
  @ApiProperty() @Matches(/^[1-9]\d{0,17}$/) amountPaise!: string;
}
@Controller('v1/store/cod')
@ApiBearerAuth()
@UseGuards(IdentityGuard)
@UseInterceptors(DomainErrorInterceptor)
@AuthPolicy({ audience: 'store', roles: ['STORE_MANAGER'] })
export class StoreCashController {
  constructor(
    @Inject(RIDER_CASH) private readonly cash: RiderCash,
    @Inject(StoreScopeGuard) private readonly scope: StoreScopeGuard,
  ) {}
  @Post('deposits')
  @ApiOperation({ operationId: 'storeCodDeposit' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  async deposit(
    @CurrentPrincipal() p: Principal,
    @Body() body: DepositDto,
    @Headers('idempotency-key') key?: string,
  ) {
    if (!key || key.length > 150)
      throw new HttpException({ code: 'IDEMPOTENCY_KEY_REQUIRED' }, 400);
    // The named rider must be linked to the deposit store; the cash service
    // additionally re-checks the actor's live assignment in its transaction.
    await this.scope.assertDepositRiderLinked(body.storeId, body.riderId);
    const reference = `cash-${createHash('sha256')
      .update(JSON.stringify([p.userId, body.storeId, body.riderId, key]))
      .digest('hex')
      .slice(0, 32)}`;
    return this.cash.recordDeposit({ ...body, actorId: p.userId, depositReference: reference });
  }
}

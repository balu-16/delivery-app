import {
  Body,
  Controller,
  Get,
  HttpException,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiProperty, ApiQuery } from '@nestjs/swagger';
import { AuthPolicy, CurrentPrincipal } from '../../../modules/identity/contracts/http.js';
import { IdentityGuard } from '../../../modules/identity/contracts/identity-guard.js';
import type { Principal } from '../../../modules/identity/contracts/identity.js';
import { SUPPORT, type Support } from '../../../modules/support/contracts/support.js';
import { RATINGS, type Ratings } from '../../../modules/ratings/contracts/ratings.js';
import { DomainErrorInterceptor } from '../../domain-errors.js';
import {
  TicketCreateDto,
  TicketMessageDto,
  TicketUpdateDto,
  UploadDto,
  RatingDto,
  ProductRatingDto,
  EditRatingDto,
  P11PageDto,
} from '../../p11-dto.js';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
class RatingAggregateView {
  @ApiProperty() count!: number;
  @ApiProperty() average!: number;
}
class RatingAggregateResponseView {
  @ApiProperty({ type: RatingAggregateView, nullable: true })
  aggregate!: RatingAggregateView | null;
}
class ProductReviewView {
  @ApiProperty({ format: 'uuid' }) id!: string;
  @ApiProperty() stars!: number;
  @ApiProperty({ type: String, nullable: true }) comment!: string | null;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty() raterName!: string;
  @ApiProperty() mine!: boolean;
  @ApiProperty({ format: 'uuid' }) targetId!: string;
}
class ProductReviewsPageView {
  @ApiProperty({ type: ProductReviewView, isArray: true }) items!: ProductReviewView[];
  @ApiProperty({ type: String, nullable: true, format: 'uuid' }) nextCursor!: string | null;
}
class ProductRatingCreatedView {
  @ApiProperty({ format: 'uuid' }) id!: string;
}
@Controller('v1/customer')
@ApiBearerAuth()
@UseInterceptors(DomainErrorInterceptor)
@AuthPolicy({ audience: 'customer', roles: ['CUSTOMER'] })
@UseGuards(IdentityGuard)
export class CustomerP11Controller {
  constructor(
    @Inject(SUPPORT) private readonly support: Support,
    @Inject(RATINGS) private readonly ratings: Ratings,
  ) {}
  @Post('tickets') @ApiOperation({ operationId: 'customerCreateTicket' }) async create(
    @CurrentPrincipal() p: Principal,
    @Body() body: TicketCreateDto,
    @Headers('idempotency-key') reference?: string,
  ) {
    return { id: await this.support.create(p.userId, { ...body, reference }) };
  }
  @Get('tickets') @ApiOperation({ operationId: 'customerListTickets' }) list(
    @CurrentPrincipal() p: Principal,
    @Query('cursor') cursor?: string,
  ) {
    return this.support.list(p.userId, false, cursor);
  }
  @Get('tickets/:id') @ApiOperation({ operationId: 'customerGetTicket' }) get(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Query() page: P11PageDto,
  ) {
    return this.support.detail(p.userId, id, false, page.cursor, page.limit);
  }
  @Post('tickets/:id/messages')
  @ApiOperation({ operationId: 'customerTicketMessage' })
  async message(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Body() body: TicketMessageDto,
    @Headers('idempotency-key') reference?: string,
  ) {
    return { id: await this.support.message(p.userId, id, { ...body, reference }) };
  }
  @Patch('tickets/:id') @ApiOperation({ operationId: 'customerUpdateTicket' }) async update(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Body() body: TicketUpdateDto,
  ) {
    await this.support.update(p.userId, id, body);
    return { updated: true };
  }
  @Post('tickets/:id/reopen')
  @ApiOperation({ operationId: 'customerReopenTicket' })
  async reopen(@CurrentPrincipal() p: Principal, @Param('id') id: string) {
    await this.support.update(p.userId, id, { status: 'OPEN' });
    return { reopened: true };
  }
  @Post('ticket-attachments') @ApiOperation({ operationId: 'customerTicketUploadTarget' }) target(
    @CurrentPrincipal() p: Principal,
    @Body() body: UploadDto,
  ) {
    return this.support.uploadTarget(p.userId, body.contentType, body.size);
  }
  @Get('tickets/:id/attachments/:mediaId')
  @ApiOperation({ operationId: 'customerTicketAttachment' })
  async attachment(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Param('mediaId') mediaId: string,
  ) {
    return { url: await this.support.attachmentUrl(p.userId, id, mediaId) };
  }
  @Get('ratings/:type/:targetId/aggregate')
  @ApiOperation({ operationId: 'customerRatingAggregate' })
  @ApiOkResponse({ type: RatingAggregateResponseView })
  @ApiQuery({
    name: 'variantIds',
    required: false,
    type: [String],
    format: 'uuid',
    description: 'PRODUCT only: union aggregate across these variant ids (max 20)',
  })
  async aggregate(
    @Param('type') type: string,
    @Param('targetId') targetId: string,
    @Query('variantIds') variantIds?: string | string[],
  ) {
    if (!['ORDER', 'RIDER', 'PRODUCT'].includes(type) || !UUID_RE.test(targetId))
      throw new HttpException({ code: 'INVALID_INPUT' }, 400);
    const ids =
      variantIds === undefined ? [] : Array.isArray(variantIds) ? variantIds : [variantIds];
    if (ids.length > 20 || ids.some((id) => !UUID_RE.test(id)))
      throw new HttpException({ code: 'INVALID_INPUT' }, 400);
    if (ids.length && type !== 'PRODUCT') throw new HttpException({ code: 'INVALID_INPUT' }, 400);
    return {
      aggregate: await this.ratings.aggregate(
        type as 'ORDER' | 'RIDER' | 'PRODUCT',
        targetId,
        ids.length ? ids : undefined,
      ),
    };
  }
  @Get('ratings/PRODUCT/:variantId')
  @ApiOperation({ operationId: 'customerListProductReviews' })
  @ApiOkResponse({ type: ProductReviewsPageView })
  async listProductReviews(
    @CurrentPrincipal() p: Principal,
    @Param('variantId') variantId: string,
    @Query() page: P11PageDto,
  ) {
    if (!UUID_RE.test(variantId)) throw new HttpException({ code: 'INVALID_INPUT' }, 400);
    return this.ratings.listProductReviews(p.userId, variantId, page.cursor, page.limit ?? 20);
  }
  @Post('ratings/PRODUCT/:variantId')
  @ApiOperation({ operationId: 'customerCreateProductRating' })
  @ApiOkResponse({ type: ProductRatingCreatedView })
  async createProductRating(
    @CurrentPrincipal() p: Principal,
    @Param('variantId') variantId: string,
    @Body() body: ProductRatingDto,
  ) {
    if (!UUID_RE.test(variantId)) throw new HttpException({ code: 'INVALID_INPUT' }, 400);
    return { id: await this.ratings.createForProduct(p.userId, variantId, body) };
  }
  @Post('orders/:id/rate') @ApiOperation({ operationId: 'customerRateOrder' }) async rate(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Body() body: RatingDto,
  ) {
    return { id: await this.ratings.create(p.userId, id, body) };
  }
  @Patch('orders/:id/ratings/:ratingId')
  @ApiOperation({ operationId: 'customerEditRating' })
  async edit(
    @CurrentPrincipal() p: Principal,
    @Param('id') id: string,
    @Param('ratingId') ratingId: string,
    @Body() body: EditRatingDto,
  ) {
    await this.ratings.edit(p.userId, id, ratingId, body);
    return { updated: true };
  }
}

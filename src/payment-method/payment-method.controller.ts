import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { PaymentMethodService } from './payment-method.service';
import { CreatePaymentMethodDto } from './dto/create-payment-method.dto';
import { UpdatePaymentMethodDto } from './dto/update-payment-method.dto';

import { type PaymentMethod } from '@prisma/client';
import { CurrentUserId } from '../common';

@Controller('payment-methods')
@ApiTags('Payment Methods')
@ApiCookieAuth()
export class PaymentMethodController {
  constructor(private readonly paymentMethodService: PaymentMethodService) {}

  @Get()
  @ApiOperation({ summary: 'Get payment methods (system + default + user)' })
  @ApiResponse({ status: 200, description: 'List of payment methods' })
  async getPaymentMethodsForUser(
    @CurrentUserId() userId: string,
  ): Promise<PaymentMethod[]> {
    return this.paymentMethodService.getPaymentMethodsForUser(userId);
  }

  @Post()
  @ApiOperation({ summary: 'Create a payment method for user' })
  @ApiResponse({ status: 201, description: 'Payment method created' })
  @ApiResponse({
    status: 409,
    description: 'Payment method with this name already exists',
  })
  async createUserPaymentMethod(
    @CurrentUserId() userId: string,
    @Body() createPaymentMethodDto: CreatePaymentMethodDto,
  ): Promise<PaymentMethod> {
    return this.paymentMethodService.createUserPaymentMethod(
      userId,
      createPaymentMethodDto,
    );
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a user payment method' })
  @ApiResponse({ status: 200, description: 'Payment method updated' })
  @ApiResponse({
    status: 404,
    description: 'Payment method not found or cannot be updated',
  })
  @ApiResponse({
    status: 409,
    description: 'Payment method with this name already exists',
  })
  async updateUserPaymentMethod(
    @CurrentUserId() userId: string,
    @Param('id') paymentMethodId: string,
    @Body() updateData: UpdatePaymentMethodDto,
  ): Promise<PaymentMethod> {
    return this.paymentMethodService.updateUserPaymentMethod(
      userId,
      paymentMethodId,
      updateData,
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a user payment method' })
  @ApiResponse({ status: 204, description: 'Payment method deleted' })
  @ApiResponse({
    status: 404,
    description: 'Payment method not found or cannot be deleted',
  })
  @ApiResponse({
    status: 400,
    description: 'Cannot delete payment method used in transactions',
  })
  async deleteUserPaymentMethod(
    @CurrentUserId() userId: string,
    @Param('id') paymentMethodId: string,
  ): Promise<void> {
    await this.paymentMethodService.deleteUserPaymentMethod(
      userId,
      paymentMethodId,
    );
  }
}

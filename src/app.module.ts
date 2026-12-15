import { Module, ValidationPipe } from '@nestjs/common';
import { APP_FILTER, APP_INTERCEPTOR, APP_PIPE } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { UserModule } from './user/user.module';
import { DatabaseModule } from './database/database.module';
import { AuthModule } from './auth/auth.module';
import { BookModule } from './book/book.module';
import { LoansModule } from './loans/loans.module';
import { DpsModule } from './dps/dps.module';
import { PremiumsModule } from './premiums/premiums.module';
import { TransactionModule } from './transaction/transaction.module';
import { CategoryModule } from './category/category.module';
import { PaymentMethodModule } from './payment-method/payment-method.module';
import { RecurringExpenseModule } from './recurring-expense/recurring-expense.module';
import { GoalsModule } from './goals/goals.module';
import { EmergencyFundsModule } from './emergency-funds/emergency-funds.module';
import { SinkingFundsModule } from './sinking-funds/sinking-funds.module';
import { CashFlowModule } from './cash-flow/cash-flow.module';
import { InsightsModule } from './insights/insights.module';
import { SpendingTrendsModule } from './spending-trends/spending-trends.module';
import { ThrottlerModule } from '@nestjs/throttler';
import { EmailNotificationModule } from './email-notification/email-notification.module';
import { CloudinaryModule } from './cloudinary/cloudinary.module';
import { CronModule } from './cron/cron.module';
import { AllocationModule } from './allocation/allocation.module';
import { WalletModule } from './wallet/wallet.module';
import { TransferModule } from './transfer/transfer.module';
import { HealthController } from './health/health.controller';
import { AllExceptionsFilter, ResponseInterceptor } from './common';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    ThrottlerModule.forRoot([{ ttl: 60000, limit: 10 }]),
    DatabaseModule,
    UserModule,
    AuthModule,
    BookModule,
    LoansModule,
    DpsModule,
    PremiumsModule,
    TransactionModule,
    CategoryModule,
    PaymentMethodModule,
    RecurringExpenseModule,
    GoalsModule,
    EmergencyFundsModule,
    SinkingFundsModule,
    CashFlowModule,
    InsightsModule,
    SpendingTrendsModule,
    EmailNotificationModule,
    CloudinaryModule,
    CronModule,
    AllocationModule,
    WalletModule,
    TransferModule,
  ],
  controllers: [HealthController],
  providers: [
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    },
    { provide: APP_INTERCEPTOR, useClass: ResponseInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}

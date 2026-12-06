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
  Query,
} from '@nestjs/common';
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
  ApiParam,
} from '@nestjs/swagger';
import { CategoryService } from './category.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

import { type Category } from '@prisma/client';
import { CurrentUserId } from '../common';

@Controller('categories')
@ApiTags('Categories')
@ApiCookieAuth()
export class CategoryController {
  constructor(private readonly categoryService: CategoryService) {}

  @Get()
  @ApiOperation({ summary: 'Get all categories (system + default + user)' })
  @ApiResponse({
    status: 200,
    description: 'List of categories',
  })
  async getCategoriesForUser(
    @CurrentUserId() userId: string,
    @Query('isIncome') isIncome?: string,
  ): Promise<Category[]> {
    const parsedIsIncome =
      isIncome === 'true' ? true : isIncome === 'false' ? false : undefined;
    return this.categoryService.getCategoriesForUser(userId, parsedIsIncome);
  }

  @Get('default')
  @ApiOperation({ summary: 'Get default categories (shared across users)' })
  @ApiResponse({
    status: 200,
    description: 'List of default categories',
  })
  async getDefaultCategories(): Promise<Category[]> {
    return this.categoryService.getDefaultCategories();
  }

  @Get('system')
  @ApiOperation({ summary: 'Get system categories (read-only)' })
  @ApiResponse({
    status: 200,
    description: 'List of system categories',
  })
  async getSystemCategories(): Promise<Category[]> {
    return this.categoryService.getSystemCategories();
  }

  @Post()
  @ApiOperation({ summary: 'Create a category for the user' })
  @ApiResponse({
    status: 201,
    description: 'Category created',
  })
  @ApiResponse({
    status: 409,
    description: 'Category with this name already exists',
  })
  async createUserCategory(
    @CurrentUserId() userId: string,
    @Body() createCategoryDto: CreateCategoryDto,
  ): Promise<Category> {
    return this.categoryService.createUserCategory(userId, createCategoryDto);
  }

  @Put(':id')
  @ApiOperation({ summary: 'Update a user category' })
  @ApiParam({ name: 'id', description: 'Category ID' })
  @ApiResponse({
    status: 200,
    description: 'Category updated',
  })
  @ApiResponse({
    status: 404,
    description: 'Category not found or cannot be updated',
  })
  @ApiResponse({
    status: 409,
    description: 'Category with this name already exists',
  })
  async updateUserCategory(
    @CurrentUserId() userId: string,
    @Param('id') categoryId: string,
    @Body() updateData: UpdateCategoryDto,
  ): Promise<Category> {
    return this.categoryService.updateUserCategory(
      userId,
      categoryId,
      updateData,
    );
  }

  @Delete(':id')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a user category' })
  @ApiParam({ name: 'id', description: 'Category ID' })
  @ApiResponse({ status: 204, description: 'Category deleted' })
  @ApiResponse({
    status: 404,
    description: 'Category not found or cannot be deleted',
  })
  @ApiResponse({
    status: 400,
    description: 'Cannot delete category used in transactions',
  })
  async deleteUserCategory(
    @CurrentUserId() userId: string,
    @Param('id') categoryId: string,
  ): Promise<void> {
    await this.categoryService.deleteUserCategory(userId, categoryId);
  }

  @Get('system-expenses')
  @ApiOperation({
    summary: 'Get categories suitable for expenses/sinking funds',
  })
  getExpenseCategories() {
    return this.categoryService.getExpenseCategories();
  }
}

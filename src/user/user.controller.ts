import { Controller, Get, Body, Patch, Delete } from '@nestjs/common';
import {
  ApiTags,
  ApiCookieAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { UserService } from './user.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { CurrentUserId } from '../common';

@Controller('user')
@ApiTags('User')
@ApiCookieAuth()
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get the signed-in user' })
  @ApiResponse({ status: 200, description: 'User details' })
  findMe(@CurrentUserId() userId: string) {
    return this.userService.findOne(userId);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update the signed-in user' })
  @ApiResponse({ status: 200, description: 'Updated user' })
  updateMe(
    @CurrentUserId() userId: string,
    @Body() updateUserDto: UpdateUserDto,
  ) {
    return this.userService.update(userId, updateUserDto);
  }

  @Delete('me')
  @ApiOperation({ summary: 'Delete the signed-in user' })
  @ApiResponse({ status: 200, description: 'Deleted user' })
  removeMe(@CurrentUserId() userId: string) {
    return this.userService.remove(userId);
  }
}

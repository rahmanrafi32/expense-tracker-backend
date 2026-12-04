import {
  Controller,
  Get,
  Body,
  Patch,
  Delete,
  UseGuards,
  Req,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { UserService } from './user.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { AuthGuard } from '@nestjs/passport';
import type { AuthenticatedRequest } from '../common';

@Controller('user')
@ApiTags('User')
@ApiBearerAuth('jwt')
@UseGuards(AuthGuard('jwt'))
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get('me')
  @ApiOperation({ summary: 'Get the signed-in user' })
  @ApiResponse({ status: 200, description: 'User details' })
  findMe(@Req() request: AuthenticatedRequest) {
    return this.userService.findOne(request.user.userId);
  }

  @Patch('me')
  @ApiOperation({ summary: 'Update the signed-in user' })
  @ApiResponse({ status: 200, description: 'Updated user' })
  updateMe(
    @Req() request: AuthenticatedRequest,
    @Body() updateUserDto: UpdateUserDto,
  ) {
    return this.userService.update(request.user.userId, updateUserDto);
  }

  @Delete('me')
  @ApiOperation({ summary: 'Delete the signed-in user' })
  @ApiResponse({ status: 200, description: 'Deleted user' })
  removeMe(@Req() request: AuthenticatedRequest) {
    return this.userService.remove(request.user.userId);
  }
}

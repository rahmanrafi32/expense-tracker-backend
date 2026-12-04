import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { UpdateUserDto } from './dto/update-user.dto';
import { CloudinaryService } from '../cloudinary/cloudinary.service';

@Injectable()
export class UserService {
  private readonly logger = new Logger(UserService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cloudinaryService: CloudinaryService,
  ) {}

  async findOne(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      omit: { password: true },
    });
    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }
    return user;
  }

  async update(id: string, updateUserDto: UpdateUserDto) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { profilePic: true },
    });

    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    const oldProfilePic = user.profilePic;
    const newProfilePic = updateUserDto.profilePic;

    const updatedUser = await this.prisma.user.update({
      where: { id },
      data: updateUserDto,
      omit: { password: true },
    });

    if (oldProfilePic && newProfilePic && oldProfilePic !== newProfilePic) {
      try {
        await this.cloudinaryService.deleteImage(oldProfilePic);
      } catch (error) {
        this.logger.error(
          `Failed to delete old profile image "${oldProfilePic}"`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }
    return updatedUser;
  }

  async remove(id: string) {
    const user = await this.prisma.user.findUnique({
      where: { id },
      select: { profilePic: true },
    });

    if (!user) {
      throw new NotFoundException(`User with id ${id} not found`);
    }

    const profilePic = user.profilePic;

    const deletedUser = await this.prisma.user.delete({
      where: { id },
      omit: { password: true },
    });

    if (profilePic) {
      try {
        await this.cloudinaryService.deleteImage(profilePic);
      } catch (error) {
        this.logger.error(
          `Failed to delete profile image "${profilePic}" after deleting user "${id}"`,
          error instanceof Error ? error.stack : String(error),
        );
      }
    }

    return deletedUser;
  }
}

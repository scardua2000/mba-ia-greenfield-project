import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Res,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { PartUrlResponseDto } from './dto/part-url-response.dto';
import { SignedUrlDto } from './dto/signed-url.dto';
import { StartUploadResponseDto } from './dto/start-upload-response.dto';
import { UploadStateResponseDto } from './dto/upload-state-response.dto';
import { VideoDetailsDto } from './dto/video-details.dto';
import { PUBLIC_VIDEO_THROTTLE } from './public-throttle';
import { VideosService } from './videos.service';

@ApiTags('videos')
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(201)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Creates a draft video in the channel of the authenticated user and opens the S3 multipart upload. The client then sends each part straight to storage with the URLs from the part-URL route.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload opened',
    type: StartUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'The authenticated user has no channel',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 413,
    description: 'The declared size is above the maximum allowed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 415,
    description: 'The content type is neither video/mp4 nor video/quicktime',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests from this client',
  })
  async startUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<StartUploadResponseDto> {
    return this.videosService.startUpload(user.sub, dto);
  }

  @SkipThrottle()
  @Get(':publicId/upload')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the state of an open upload',
    description:
      'Lists the parts already stored for the upload of a draft video, so a client that lost its connection resumes by sending only the missing parts. Owner only.',
  })
  @ApiResponse({
    status: 200,
    description: 'Parts already stored',
    type: UploadStateResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown video or not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not in draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getUploadState(
    @Param('publicId') publicId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<UploadStateResponseDto> {
    return this.videosService.getUploadState(publicId, user.sub);
  }

  @SkipThrottle()
  @Get(':publicId/upload/parts/:partNumber')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get a presigned URL for one part',
    description:
      'Returns a short-lived presigned PUT URL for one part of the upload. The browser sends the part bytes straight to storage and reads the ETag response header. Owner only.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned URL for the part',
    type: PartUrlResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'The part number is not an integer or is out of range',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown video or not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is not in draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getPartUrl(
    @Param('publicId') publicId: string,
    @Param('partNumber', ParseIntPipe) partNumber: number,
    @CurrentUser() user: JwtPayload,
  ): Promise<PartUrlResponseDto> {
    return this.videosService.getPartUrl(publicId, user.sub, partNumber);
  }

  @SkipThrottle()
  @Post(':publicId/upload/complete')
  @HttpCode(202)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Complete the upload',
    description:
      'Checks the submitted parts against storage, completes the multipart upload, verifies the stored size and hands the video to the processing queue. Repeating the call returns 200 with the same body and no side effect. Owner only.',
  })
  @ApiResponse({
    status: 200,
    description: 'The video was already completed; nothing was changed',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 202,
    description: 'Upload completed and video queued for processing',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed or the parts do not match storage',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown video or not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'The video is in error or has no open upload',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description: 'The stored size differs from the declared size',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @Param('publicId') publicId: string,
    @CurrentUser() user: JwtPayload,
    @Body() dto: CompleteUploadDto,
    @Res({ passthrough: true }) response: Response,
  ): Promise<CompleteUploadResponseDto> {
    const { accepted, ...body } = await this.videosService.completeUpload(
      publicId,
      user.sub,
      dto.parts,
    );
    if (!accepted) {
      response.status(200);
    }
    return body;
  }

  @SkipThrottle()
  @Get(':publicId')
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get the details and status of a video',
    description:
      'Returns the status of the video (draft, processing, ready or error), the details extracted by the worker and, once ready, a short-lived thumbnail URL. Owner only.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video status and details',
    type: VideoDetailsDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown video or not the owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDetails(
    @Param('publicId') publicId: string,
    @CurrentUser() user: JwtPayload,
  ): Promise<VideoDetailsDto> {
    return this.videosService.getOwnerDetails(publicId, user.sub);
  }

  @Public()
  @Get(':publicId/stream')
  @Throttle(PUBLIC_VIDEO_THROTTLE)
  @ApiOperation({
    summary: 'Get a short-lived URL to stream a video',
    description:
      'Returns a presigned URL from which a player reads a ready video with Range requests. Public: no token needed. Only a video in ready is served.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned stream URL',
    type: SignedUrlDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown video or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests from this client',
  })
  async getStreamUrl(
    @Param('publicId') publicId: string,
  ): Promise<SignedUrlDto> {
    return this.videosService.getStreamUrl(publicId);
  }

  @Public()
  @Get(':publicId/download')
  @Throttle(PUBLIC_VIDEO_THROTTLE)
  @ApiOperation({
    summary: 'Get a short-lived URL to download the original file',
    description:
      'Returns a presigned URL that makes the browser save the original file under its original name. Public: no token needed. Only a video in ready is served.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned download URL',
    type: SignedUrlDto,
  })
  @ApiResponse({
    status: 404,
    description: 'Unknown video or not ready',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests from this client',
  })
  async getDownloadUrl(
    @Param('publicId') publicId: string,
  ): Promise<SignedUrlDto> {
    return this.videosService.getDownloadUrl(publicId);
  }
}

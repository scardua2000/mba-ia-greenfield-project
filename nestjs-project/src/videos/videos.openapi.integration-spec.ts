import { INestApplication } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { OpenAPIObject } from '@nestjs/swagger';
import { AppModule } from '../app.module';
import { buildSwaggerDocument } from '../swagger/swagger-document';

type Operation = {
  security?: Record<string, unknown>[];
  parameters?: { name: string; in: string; required?: boolean; schema?: any }[];
  requestBody?: {
    content: Record<string, { schema: Record<string, unknown> }>;
  };
  responses: Record<
    string,
    { content?: Record<string, { schema?: Record<string, unknown> }> }
  >;
};

const ENVELOPE_REF = '#/components/schemas/ApiErrorEnvelope';

const VIDEO_ROUTES = [
  { path: '/videos', method: 'post', owner: true },
  { path: '/videos/{publicId}', method: 'get', owner: true },
  { path: '/videos/{publicId}/upload', method: 'get', owner: true },
  {
    path: '/videos/{publicId}/upload/parts/{partNumber}',
    method: 'get',
    owner: true,
  },
  { path: '/videos/{publicId}/upload/complete', method: 'post', owner: true },
  { path: '/videos/{publicId}/stream', method: 'get', owner: false },
  { path: '/videos/{publicId}/download', method: 'get', owner: false },
] as const;

describe('OpenAPI document of the video routes (integration)', () => {
  let app: INestApplication;
  let document: OpenAPIObject;

  beforeAll(async () => {
    app = await NestFactory.create(AppModule, { logger: false });
    document = buildSwaggerDocument(app);
  }, 30_000);

  afterAll(async () => {
    await app.close();
  });

  function operationOf(path: string, method: string): Operation {
    const paths = document.paths as unknown as Record<
      string,
      Record<string, Operation>
    >;
    return paths[path][method];
  }

  function schemaOf(name: string): {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  } {
    return (
      document.components?.schemas as Record<
        string,
        {
          properties?: Record<string, Record<string, unknown>>;
          required?: string[];
        }
      >
    )[name];
  }

  function responseSchemaName(
    path: string,
    method: string,
    status: string,
  ): string {
    const ref = operationOf(path, method).responses[status]?.content?.[
      'application/json'
    ]?.schema?.['$ref'] as string | undefined;
    return (ref ?? '').replace('#/components/schemas/', '');
  }

  it('lists exactly the seven video paths and methods', () => {
    const paths = document.paths as unknown as Record<
      string,
      Record<string, unknown>
    >;
    const documented = Object.entries(paths)
      .filter(([path]) => path.startsWith('/videos'))
      .flatMap(([path, methods]) =>
        Object.keys(methods).map((method) => `${method} ${path}`),
      )
      .sort();

    expect(documented).toEqual(
      VIDEO_ROUTES.map(({ path, method }) => `${method} ${path}`).sort(),
    );
  });

  it.each(VIDEO_ROUTES.filter((route) => route.owner))(
    '$method $path requires the access-token bearer',
    ({ path, method }) => {
      const security = operationOf(path, method).security ?? [];

      expect(security.some((entry) => 'access-token' in entry)).toBe(true);
    },
  );

  it.each(VIDEO_ROUTES.filter((route) => !route.owner))(
    '$method $path declares no security requirement',
    ({ path, method }) => {
      expect(operationOf(path, method).security ?? []).toHaveLength(0);
    },
  );

  it('references ApiErrorEnvelope in every documented error response but the throttler one', () => {
    for (const { path, method } of VIDEO_ROUTES) {
      const responses = operationOf(path, method).responses;
      const errorStatuses = Object.keys(responses).filter(
        (status) => Number(status) >= 400 && status !== '429',
      );
      expect(errorStatuses.length).toBeGreaterThan(0);

      for (const status of errorStatuses) {
        const schema =
          responses[status].content?.['application/json']?.schema ?? {};
        expect({ path, method, status, ref: schema['$ref'] }).toEqual({
          path,
          method,
          status,
          ref: ENVELOPE_REF,
        });
      }
    }
  });

  it('documents 429 on the routes the rate limit applies to and not on the polled owner routes', () => {
    const has429 = (path: string, method: string) =>
      '429' in operationOf(path, method).responses;

    expect(has429('/videos', 'post')).toBe(true);
    expect(has429('/videos/{publicId}/stream', 'get')).toBe(true);
    expect(has429('/videos/{publicId}/download', 'get')).toBe(true);
    expect(has429('/videos/{publicId}', 'get')).toBe(false);
    expect(has429('/videos/{publicId}/upload', 'get')).toBe(false);
    expect(has429('/videos/{publicId}/upload/parts/{partNumber}', 'get')).toBe(
      false,
    );
    expect(has429('/videos/{publicId}/upload/complete', 'post')).toBe(false);
  });

  it('declares the path parameters with their types', () => {
    const publicId = operationOf('/videos/{publicId}', 'get').parameters?.find(
      (parameter) => parameter.name === 'publicId',
    );
    const partNumber = operationOf(
      '/videos/{publicId}/upload/parts/{partNumber}',
      'get',
    ).parameters?.find((parameter) => parameter.name === 'partNumber');

    expect(publicId).toMatchObject({
      in: 'path',
      required: true,
      schema: { type: 'string' },
    });
    expect(partNumber).toMatchObject({
      in: 'path',
      required: true,
      schema: { type: 'number' },
    });
  });

  describe('request bodies', () => {
    it('describes the body of POST /videos with its three fields', () => {
      const body = operationOf('/videos', 'post').requestBody;
      const ref = body?.content['application/json'].schema['$ref'] as string;
      expect(ref).toBe('#/components/schemas/CreateVideoDto');

      const schema = schemaOf('CreateVideoDto');
      expect(Object.keys(schema.properties ?? {}).sort()).toEqual([
        'contentType',
        'fileName',
        'sizeBytes',
      ]);
      expect(schema.required?.slice().sort()).toEqual([
        'contentType',
        'fileName',
        'sizeBytes',
      ]);
      expect(schema.properties?.sizeBytes.type).toMatch(/integer|number/);
      expect(schema.properties?.contentType.enum).toEqual([
        'video/mp4',
        'video/quicktime',
      ]);
    });

    it('describes the body of POST .../upload/complete as a list of parts', () => {
      const body = operationOf(
        '/videos/{publicId}/upload/complete',
        'post',
      ).requestBody;
      const ref = body?.content['application/json'].schema['$ref'] as string;
      expect(ref).toBe('#/components/schemas/CompleteUploadDto');

      const parts = schemaOf('CompleteUploadDto').properties?.parts;
      expect(parts?.type).toBe('array');
      expect(parts?.minItems).toBe(1);
      expect(parts?.maxItems).toBe(10000);
      expect((parts?.items as Record<string, unknown>)['$ref'] as string).toBe(
        '#/components/schemas/UploadPartDto',
      );

      const part = schemaOf('UploadPartDto');
      expect(Object.keys(part.properties ?? {}).sort()).toEqual([
        'eTag',
        'partNumber',
      ]);
      expect(part.required?.slice().sort()).toEqual(['eTag', 'partNumber']);
    });
  });

  describe('response schemas', () => {
    it.each([
      [
        '/videos',
        'post',
        '201',
        'StartUploadResponseDto',
        [
          'partSizeBytes',
          'publicId',
          'status',
          'title',
          'totalParts',
          'uploadId',
        ],
      ],
      [
        '/videos/{publicId}',
        'get',
        '200',
        'VideoDetailsDto',
        [
          'createdAt',
          'durationSeconds',
          'failureReason',
          'height',
          'metadata',
          'originalFilename',
          'publicId',
          'status',
          'thumbnailUrl',
          'title',
          'updatedAt',
          'videoCodec',
          'width',
        ],
      ],
      [
        '/videos/{publicId}/upload',
        'get',
        '200',
        'UploadStateResponseDto',
        ['parts', 'partSizeBytes', 'publicId', 'totalParts', 'uploadId'],
      ],
      [
        '/videos/{publicId}/upload/parts/{partNumber}',
        'get',
        '200',
        'PartUrlResponseDto',
        ['expiresAt', 'partNumber', 'url'],
      ],
      [
        '/videos/{publicId}/upload/complete',
        'post',
        '202',
        'CompleteUploadResponseDto',
        ['publicId', 'status'],
      ],
      [
        '/videos/{publicId}/upload/complete',
        'post',
        '200',
        'CompleteUploadResponseDto',
        ['publicId', 'status'],
      ],
      [
        '/videos/{publicId}/stream',
        'get',
        '200',
        'SignedUrlDto',
        ['expiresAt', 'url'],
      ],
      [
        '/videos/{publicId}/download',
        'get',
        '200',
        'SignedUrlDto',
        ['expiresAt', 'url'],
      ],
    ])(
      '%s %s %s returns %s with the exact field names',
      (path, method, status, schemaName, fields) => {
        expect(responseSchemaName(path, method, status)).toBe(schemaName);

        const properties = Object.keys(schemaOf(schemaName).properties ?? {});

        expect(properties.slice().sort()).toEqual(fields.slice().sort());
      },
    );

    it('marks the extracted details of a video as nullable', () => {
      const properties = schemaOf('VideoDetailsDto').properties ?? {};

      for (const field of [
        'failureReason',
        'durationSeconds',
        'width',
        'height',
        'videoCodec',
        'metadata',
        'thumbnailUrl',
      ]) {
        expect({ field, nullable: properties[field].nullable }).toEqual({
          field,
          nullable: true,
        });
      }
    });

    it('never names an internal field in any video schema', () => {
      const names = [
        'StartUploadResponseDto',
        'VideoDetailsDto',
        'UploadStateResponseDto',
        'PartUrlResponseDto',
        'CompleteUploadResponseDto',
        'SignedUrlDto',
      ];
      const internal = [
        'id',
        'storageKey',
        'storage_key',
        'channelId',
        'declaredSizeBytes',
      ];

      for (const name of names) {
        const properties = Object.keys(schemaOf(name).properties ?? {});
        for (const key of internal) {
          expect({ name, key, present: properties.includes(key) }).toEqual({
            name,
            key,
            present: false,
          });
        }
      }
    });
  });
});

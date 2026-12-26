import { DataSource } from 'typeorm';
import { User } from '../users/entities/user.entity';
import { Channel } from '../channels/entities/channel.entity';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Video } from '../videos/entities/video.entity';
import { CreateUsersAndChannels1775687773260 } from './migrations/1775687773260-CreateUsersAndChannels';
import { CreateAuthTokens1777579850478 } from './migrations/1777579850478-CreateAuthTokens';
import { CreateVideos1798237738678 } from './migrations/1798237738678-CreateVideos';
import { createTestDataSource } from '../test/create-test-data-source';

// Children before parents: DROP ... CASCADE on tables linked by foreign keys
// must run one at a time, otherwise parallel drops deadlock.
const MANAGED_TABLES = [
  'videos',
  'refresh_tokens',
  'verification_tokens',
  'channels',
  'users',
];

async function existingTables(
  dataSource: DataSource,
  tables: string[],
): Promise<string[]> {
  const result = await dataSource.query<{ table_name: string }[]>(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public'
       AND table_name = ANY($1::text[])
     ORDER BY table_name`,
    [tables],
  );
  return result.map((r) => r.table_name);
}

async function enumExists(
  dataSource: DataSource,
  enumName: string,
): Promise<boolean> {
  const result = await dataSource.query<{ typname: string }[]>(
    `SELECT typname FROM pg_type WHERE typname = $1`,
    [enumName],
  );
  return result.length > 0;
}

describe('Database migrations (integration)', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = createTestDataSource(
      [User, Channel, RefreshToken, VerificationToken, Video],
      {
        synchronize: false,
        migrations: [
          CreateUsersAndChannels1775687773260,
          CreateAuthTokens1777579850478,
          CreateVideos1798237738678,
        ],
      },
    );

    await dataSource.initialize();

    for (const table of [...MANAGED_TABLES, 'migrations']) {
      await dataSource.query(`DROP TABLE IF EXISTS "${table}" CASCADE`);
    }
    await dataSource.query(
      `DROP TYPE IF EXISTS "verification_tokens_type_enum" CASCADE`,
    );
    await dataSource.query(`DROP TYPE IF EXISTS "videos_status_enum" CASCADE`);
  });

  afterAll(async () => {
    // The revert tests undo the last migrations, leaving tables missing.
    // Re-apply so the shared DB is fully migrated when subsequent suites run.
    await dataSource.runMigrations();
    await dataSource.destroy();
  });

  it('should apply all migrations and create all five tables', async () => {
    const ranMigrations = await dataSource.runMigrations();

    expect(ranMigrations).toHaveLength(3);

    const tableNames = await existingTables(dataSource, MANAGED_TABLES);
    expect(tableNames).toEqual(
      [...MANAGED_TABLES].sort((a, b) => a.localeCompare(b)),
    );
    expect(await enumExists(dataSource, 'videos_status_enum')).toBe(true);
  });

  it('should revert the last migration and remove videos and its enum', async () => {
    await dataSource.undoLastMigration();

    expect(await existingTables(dataSource, ['videos'])).toHaveLength(0);
    expect(await enumExists(dataSource, 'videos_status_enum')).toBe(false);
    expect(
      await existingTables(dataSource, [
        'refresh_tokens',
        'verification_tokens',
      ]),
    ).toHaveLength(2);
  });

  it('should revert the auth tokens migration and remove token tables', async () => {
    await dataSource.undoLastMigration();

    expect(
      await existingTables(dataSource, [
        'refresh_tokens',
        'verification_tokens',
      ]),
    ).toHaveLength(0);
  });
});

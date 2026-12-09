export default {
  schema: './src/db/schema.ts',
  out: './drizzle',
  dialect: 'postgresql',
  dbCredentials: {
    url: process.env['DATABASE_URL'] ?? 'postgres://clipopo:clipopo_dev@127.0.0.1:5432/clipopo',
  },
};

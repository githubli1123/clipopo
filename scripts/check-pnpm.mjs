const execPath = process.env.npm_execpath ?? '';
if (!execPath.includes('pnpm')) {
  console.error(
    '\n[clipopo] Error: Only pnpm is allowed in this repository. Run `pnpm install`.\n',
  );
  process.exit(1);
}

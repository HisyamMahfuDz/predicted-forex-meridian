// Sandbox entrypoint for predicted-forex-week-01 (program/v1, Node 22).
// The live bot runs on the entrant's own machine (node/bot.mjs); this
// offline entrypoint only copies the bind receipt to /output.
import { copyFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const botDir = process.env.MAKEFUN_BOT_DIR ?? '/bot';
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

mkdirSync(outputDir, { recursive: true });
try {
  copyFileSync(join(botDir, 'PREDICTED.json'), join(outputDir, 'PREDICTED.json'));
} catch (err) {
  console.error(`PREDICTED.json could not be copied from ${botDir}: ${(err as Error).message}`);
  process.exit(1);
}
console.log('PREDICTED.json copied to output');

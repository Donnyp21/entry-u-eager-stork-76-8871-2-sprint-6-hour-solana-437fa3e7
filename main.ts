// Entry point: the grader runs `node /bot/main.ts` (Node 22 strips the types; no build,
// no install). The strategy lives in strategy.ts; the SDK shim is vendored byte for byte
// in vendor/makefun-bot.ts.

import { runBot } from './vendor/makefun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

await runBot(createStrategy(DEFAULT_PARAMS));

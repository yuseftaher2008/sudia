/**
 * Test-only side effects. MUST be the first import of every suite file
 * (after dotenv): it forces LOG_LEVEL=silent so pino's per-request lines
 * don't interleave with the suite's own output.
 */

process.env.LOG_LEVEL = "silent";

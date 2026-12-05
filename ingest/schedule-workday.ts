// npm run schedule:workday               set up (or update) the scheduled Workday push on this Mac
// npm run schedule:workday -- --remove   take it off again
//
// Installs a launchd agent that starts `push-workday.ts --auto` every hour while
// you're logged in, and once right away. Each run decides for itself whether a
// Workday fetch is due (about every 6 hours), so the hourly start only means
// "never more than an hour late", e.g. after the Mac wakes up. Runs with nothing
// to do end in a single log line. Problems show up as macOS notifications.
//
// The job points at this folder and this Node: run it again after moving the
// project or switching Node installs.

import { execFileSync } from 'node:child_process';
import { accessSync, constants, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT } from './paths.ts';

export const LABEL = 'tech.trackship.push-workday';
export const plistPath = () => join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`);
export const logPath = () => join(homedir(), 'Library', 'Logs', 'trackship-push-workday.log');

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function launchdPlist(o: { node: string; root: string; log: string }): string {
  const args = [o.node, '--env-file-if-exists=.env', '--import', 'tsx', 'ingest/push-workday.ts', '--auto'];
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>WorkingDirectory</key>
  <string>${xml(o.root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>${xml(`${dirname(o.node)}:/usr/bin:/bin:/usr/sbin:/sbin`)}</string>
  </dict>
  <key>StartInterval</key>
  <integer>3600</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xml(o.log)}</string>
  <key>StandardErrorPath</key>
  <string>${xml(o.log)}</string>
</dict>
</plist>
`;
}

/** The `node` on PATH as typed (e.g. /opt/homebrew/bin/node), not its versioned target, so Node upgrades don't break the job. */
function findNode(): string {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir || dir.includes('node_modules')) continue;
    try {
      accessSync(join(dir, 'node'), constants.X_OK);
      return join(dir, 'node');
    } catch {
      // not here
    }
  }
  return process.execPath;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  if (process.platform !== 'darwin') throw new Error('This sets up a macOS launchd job; on other systems, run `npm run push:workday` from cron instead.');
  const domain = `gui/${userInfo().uid}`;
  const unload = () => {
    try {
      execFileSync('launchctl', ['bootout', `${domain}/${LABEL}`], { stdio: 'ignore' });
    } catch {
      // wasn't loaded
    }
  };

  if (process.argv.includes('--remove')) {
    unload();
    rmSync(plistPath(), { force: true });
    console.log('Scheduled Workday push removed. (The site keeps its last upload.)');
    return;
  }

  if (!process.env.INGEST_UPLOAD_TOKEN) throw new Error('INGEST_UPLOAD_TOKEN is not set in .env (see README): the job would have nothing to upload with.');
  mkdirSync(dirname(plistPath()), { recursive: true });
  mkdirSync(dirname(logPath()), { recursive: true });
  writeFileSync(plistPath(), launchdPlist({ node: findNode(), root: ROOT, log: logPath() }));

  unload();
  // launchd can take a moment to let go of the old job.
  for (let attempt = 1; ; attempt++) {
    try {
      execFileSync('launchctl', ['bootstrap', domain, plistPath()], { stdio: 'pipe' });
      break;
    } catch (e) {
      if (attempt >= 5) throw e;
      await sleep(500 * attempt);
    }
  }
  console.log(`Scheduled: this Mac pushes Workday listings to the site on its own (checks hourly, fetches about every 6 hours).
It has started a first run now. Log: ${logPath()}
To stop it: npm run schedule:workday -- --remove`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}

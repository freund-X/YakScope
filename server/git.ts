import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type {
  GitBranchRecord,
  GitCommitRecord,
  GitSnapshotInput,
} from '../src/core/reconcile.js';

const execFileAsync = promisify(execFile);

async function runGit(cwd: string, args: string[]): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', args, {
      cwd,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return stdout.trim();
  } catch {
    return null;
  }
}

export async function scanGitRepo(workspacePath: string): Promise<GitSnapshotInput> {
  const repoRoot = await runGit(workspacePath, ['rev-parse', '--show-toplevel']);
  if (!repoRoot) {
    return {
      available: false,
      branches: [],
      mergedBranches: [],
      commits: [],
      dirtyFiles: [],
    };
  }

  const [headRaw, refsRaw, mergedRaw, logRaw, statusRaw] = await Promise.all([
    runGit(repoRoot, ['rev-parse', '--abbrev-ref', 'HEAD']),
    runGit(repoRoot, [
      'for-each-ref',
      '--format=%(refname:short)|%(committerdate:iso-strict)',
      'refs/heads',
    ]),
    runGit(repoRoot, ['branch', '--merged', '--format=%(refname:short)']),
    runGit(repoRoot, [
      'log',
      '-n',
      '120',
      '--date=iso-strict',
      '--format=@@@%H|%cI|%D|%s',
      '--name-only',
    ]),
    runGit(repoRoot, ['status', '--porcelain']),
  ]);

  const currentBranch = headRaw || 'main';
  const mergedBranches = (mergedRaw ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  const mergedSet = new Set(mergedBranches);

  const commits: GitCommitRecord[] = [];
  if (logRaw) {
    const chunks = logRaw.split('@@@').filter((c) => c.trim().length > 0);
    for (const chunk of chunks) {
      const lines = chunk.split(/\r?\n/);
      const header = lines[0] ?? '';
      const [hash = '', dateIso = '', refs = '', ...subjectParts] = header.split('|');
      const subject = subjectParts.join('|').trim();
      const files = lines
        .slice(1)
        .map((l) => l.trim().replaceAll('\\', '/'))
        .filter(Boolean);
      if (hash && dateIso) {
        commits.push({ hash, dateIso, refs, subject, files });
      }
    }
  }

  const branches: GitBranchRecord[] = [];
  if (refsRaw) {
    for (const line of refsRaw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      const [name, lastCommitIso] = trimmed.split('|');
      if (!name) continue;
      const isBase = name === 'main' || name === 'master';
      const countRaw = isBase
        ? String(commits.length)
        : await runGit(repoRoot, ['rev-list', '--count', `HEAD..${name}`]);
      branches.push({
        name,
        merged: mergedSet.has(name),
        commitCount: countRaw ? Number.parseInt(countRaw, 10) || 0 : 0,
        lastCommitIso: lastCommitIso || undefined,
      });
    }
  }

  const dirtyFiles = (statusRaw ?? '')
    .split(/\r?\n/)
    .map((l) => l.trim().slice(3).trim().replaceAll('\\', '/'))
    .filter(Boolean);

  return {
    available: true,
    repoRoot,
    currentBranch,
    branches,
    mergedBranches,
    commits,
    dirtyFiles,
  };
}

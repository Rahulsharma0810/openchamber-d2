// `/instructions/refresh` accepts one directory: the project root or a path inside it (DESIGN.md §4.4,
// §7.2). Without this, a request could point the read-only sidecar watcher at any directory on the
// machine. The root is the configured one (`projectRoot` option or the host's
// `OPENCHAMBER_PROJECT_DIR` / `OPENCHAMBER_SERVICE_PROJECT_DIR`), otherwise the first real directory
// the host names; later calls must stay inside it. Symlinks are resolved first, so a link inside the
// project cannot escape it. Nothing here writes or lists files.

import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export const OUTSIDE_PROJECT = 'DIRECTORY_OUTSIDE_PROJECT';

/** The directory is not the project root or inside it; `/instructions/refresh` answers 400. */
export class OutsideProjectError extends Error {
  readonly code = OUTSIDE_PROJECT;
  constructor(message = 'directory must be the project root or inside it') {
    super(message);
    this.name = 'OutsideProjectError';
  }
}

export interface RootGuardFs {
  realpath(p: string): Promise<string>;
  stat(p: string): Promise<{ isDirectory(): boolean }>;
}

export interface ProjectRootGuard {
  /** Canonical directory, or throws `OutsideProjectError` (also for a missing/relative directory). */
  allow(directory: string): Promise<string>;
  /** Canonical root once known. */
  root(): string | null;
}

export interface ProjectRootGuardOptions {
  /** Canonical project root. When absent, the first accepted directory becomes the root. */
  projectRoot?: string | null;
  fs?: RootGuardFs;
}

const realFs: RootGuardFs = {
  realpath: (p) => realpath(p),
  stat: (p) => stat(p),
};

const inside = (root: string, target: string): boolean => target === root || target.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

export function createProjectRootGuard(opts: ProjectRootGuardOptions = {}): ProjectRootGuard {
  const fs = opts.fs ?? realFs;
  let root: string | null = null;
  let configured = opts.projectRoot ?? null;

  return {
    async allow(directory: string): Promise<string> {
      if (typeof directory !== 'string' || directory === '' || !path.isAbsolute(directory) || directory.indexOf('\u0000') >= 0) {
        throw new OutsideProjectError();
      }
      let real: string;
      let isDir: boolean;
      try {
        real = await fs.realpath(directory);
        isDir = (await fs.stat(real)).isDirectory();
      } catch {
        throw new OutsideProjectError('directory does not exist');
      }
      if (!isDir) throw new OutsideProjectError('directory is not a folder');

      if (configured !== null) {
        let roots: string;
        try {
          roots = await fs.realpath(configured);
        } catch {
          throw new OutsideProjectError('project root is not available');
        }
        root = roots;
        if (!inside(roots, real)) throw new OutsideProjectError();
        return real;
      }
      if (root === null) {
        root = real;
        return real;
      }
      if (!inside(root, real)) throw new OutsideProjectError();
      return real;
    },
    root: () => root,
  };
}

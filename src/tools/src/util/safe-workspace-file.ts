/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This source file is part of the Cangjie project, licensed under Apache-2.0
 * with Runtime Library Exception.
 *
 * See https://cangjie-lang.cn/pages/LICENSE for license information.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

/** Validate every workspace-controlled path component before accessing an extension-owned file. */
export function checkWorkspaceFile(workspaceRoot: string, filePath: string, createParent: boolean = false): void {
  const root = path.resolve(workspaceRoot);
  const relative = path.relative(root, path.resolve(filePath));
  if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`Refusing to access a file outside the workspace: ${filePath}`);
  }
  const rootReal = fs.realpathSync(root);
  let parent = root;
  const parts = relative.split(path.sep);
  for (const part of parts.slice(0, -1)) {
    parent = path.join(parent, part);
    try {
      const stat = fs.lstatSync(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Refusing linked or non-directory workspace path: ${parent}`);
      }
    } catch (error) {
      if (!createParent || (error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      fs.mkdirSync(parent);
      const stat = fs.lstatSync(parent);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error(`Refusing linked or non-directory workspace path: ${parent}`);
      }
    }
    const resolved = fs.realpathSync(parent);
    const inside = path.relative(rootReal, resolved);
    if (!inside || inside === '..' || inside.startsWith(`..${path.sep}`) || path.isAbsolute(inside)) {
      throw new Error(`Refusing workspace path outside the workspace: ${parent}`);
    }
  }
  try {
    const stat = fs.lstatSync(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error(`Refusing linked or non-file workspace path: ${filePath}`);
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw error;
    }
  }
}

export function workspaceFileExists(workspaceRoot: string, filePath: string, createParent: boolean = false): boolean {
  checkWorkspaceFile(workspaceRoot, filePath, createParent);
  try {
    fs.lstatSync(filePath);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return false;
    }
    throw error;
  }
}

export function readWorkspaceFile(workspaceRoot: string, filePath: string): string {
  checkWorkspaceFile(workspaceRoot, filePath);
  const fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    if (!fs.fstatSync(fd).isFile()) {
      throw new Error(`Refusing non-file workspace path: ${filePath}`);
    }
    return fs.readFileSync(fd, 'utf8');
  } finally {
    fs.closeSync(fd);
  }
}

export function writeWorkspaceFile(workspaceRoot: string, filePath: string, content: string): void {
  checkWorkspaceFile(workspaceRoot, filePath, true);
  const temp = path.join(path.dirname(filePath), `.${path.basename(filePath)}.${crypto.randomBytes(12).toString('hex')}.tmp`);
  let created = false;
  try {
    const fd = fs.openSync(temp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
      (fs.constants.O_NOFOLLOW || 0), 0o600);
    created = true;
    try {
      fs.writeFileSync(fd, content);
    } finally {
      fs.closeSync(fd);
    }
    checkWorkspaceFile(workspaceRoot, filePath);
    fs.renameSync(temp, filePath);
  } catch (error) {
    if (created) {
      try {
        fs.unlinkSync(temp);
      } catch (cleanupError) {
        if ((cleanupError as NodeJS.ErrnoException).code !== 'ENOENT') {
          throw cleanupError;
        }
      }
    }
    throw error;
  }
}

export function createWorkspaceFileIfMissing(workspaceRoot: string, filePath: string): void {
  if (workspaceFileExists(workspaceRoot, filePath)) {
    return;
  }
  const fd = fs.openSync(filePath, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL |
    (fs.constants.O_NOFOLLOW || 0), 0o600);
  fs.closeSync(fd);
}

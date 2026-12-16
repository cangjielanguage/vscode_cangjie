/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This source file is part of the Cangjie project, licensed under Apache-2.0
 * with Runtime Library Exception.
 *
 * See https://cangjie-lang.cn/pages/LICENSE for license information.
 */

import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as cp from 'child_process';
import { Utility } from '../util/utils';
import { OutputHelper } from '../util/output-helper';
import { Webview } from '../util/webview';
import * as util from 'util';

export enum Commands {
  CJPM_UPDATE = 'cjpm update',
  CJPM_COVERAGE = 'cjpm build --coverage',
  LINUX_IMPLEMENT = './build/bin/main',
  WIN_IMPLEMENT = '.\\build\\bin\\main',
  CJCOV = 'cjcov -o output --html-details -i ',
  CJPM_CLEAN = 'cjpm clean',
  CJPM_RUN = 'cjpm run --skip-build',
}

export class CjcovWebview extends Webview {
  private disposable: vscode.Disposable;
  private disposableFolder: vscode.Disposable;
  private panelArray: vscode.WebviewPanel[] = [];

  constructor() {
    super();
    this.disposable = vscode.Disposable.from(
      vscode.commands.registerCommand('cangjie.cjcov', async (currentEdit: vscode.Uri) => {
        this.init(currentEdit);
      })
    );
    this.disposableFolder = vscode.Disposable.from(
      vscode.commands.registerCommand('cangjie.cjcovFloder', async (currentEdit: vscode.Uri) => {
        this.init(currentEdit);
      })
    );
  }

  static hasTraversalSegment(templatePath: string): boolean {
    return templatePath.split(/[\\/]+/).some((segment) => segment === '..');
  }

  static resolveCoveragePage(templatePath: unknown): string {
    if (typeof templatePath !== 'string' || templatePath.length === 0
      || path.isAbsolute(templatePath) || CjcovWebview.hasTraversalSegment(templatePath)) {
      throw new Error('invalid coverage page path');
    }
    const outputRoot = fs.realpathSync(path.resolve(Utility.getCjRootProjectPath(), 'output'));
    const targetPath = fs.realpathSync(path.resolve(outputRoot, templatePath));
    const relativePath = path.relative(outputRoot, targetPath);
    if (relativePath === '' || relativePath === '..' || relativePath.startsWith(`..${path.sep}`)
      || path.isAbsolute(relativePath)) {
      throw new Error('coverage page path escapes the report output directory');
    }
    if (path.extname(targetPath).toLowerCase() !== '.html' || !fs.statSync(targetPath).isFile()) {
      throw new Error('coverage page must be an HTML file');
    }
    return targetPath;
  }

  static html(templatePath: unknown): string {
    const htmlPath = CjcovWebview.resolveCoveragePage(templatePath);
    let html = fs.readFileSync(htmlPath, 'utf-8');
    const nonce = crypto.randomBytes(16).toString('hex');
    const cspMeta = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; script-src 'nonce-${nonce}';">`;
    const script = `
    <script nonce="${nonce}">
    const vscode = acquireVsCodeApi();
    let elementA = document.getElementsByTagName('a');
    for (let a of elementA) {
      a.addEventListener('click', function () {
        vscode.postMessage({
          command: 'openCoveragePage',
          path: a.title
        });
      });
    }
    </script> \n`;
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/<head[^>]*>/i, (m) => m + cspMeta);
    } else {
      html = cspMeta + html;
    }
    html = html.replace(/(?<id><\/html>)/g, (m) => {
      return script + m;
    });
    return html;
  }

  dispose(): void {
    this.disposable.dispose();
    this.disposableFolder.dispose();
  }

  async init(currentEdit: vscode.Uri): Promise<void> {
    if (process.platform !== 'linux' && process.platform !== 'win32' && process.platform !== 'darwin') {
      vscode.window.showInformationMessage('This command applies only to Linux, Windows and Mac.');
      return;
    }
    if (this.panelArray.length > 0) {
      for (const panel of this.panelArray) {
        panel.dispose();
      }
      this.panelArray.length = 0;
    }
    let filePath = Utility.rightClickPath(currentEdit);
    let workspacePath = Utility.getCjRootProjectPath();
    const isSuccess = await this.execfunc(Commands.CJPM_UPDATE, workspacePath);
    if (!isSuccess) {return;}
    const isBuildSuccess = await this.execfunc(Commands.CJPM_COVERAGE, workspacePath);
    if (!isBuildSuccess) {return;}
    const isRunSuccess = await this.execfunc(Commands.CJPM_RUN, workspacePath);
    if (!isRunSuccess) {return;}
    const isCjcovSuccess = await this.execfunc(Commands.CJCOV, workspacePath, filePath);
    if (!isCjcovSuccess) {return;}

    super.newPanel('cjcovWebview', 'index.html', { localResourceRoots: [] });
    try {
      this.panel.webview.html = CjcovWebview.html('./index.html');
    } catch (error) {
      vscode.window.showErrorMessage(`Failed to load coverage report: ${error.message}`);
      return;
    }
    this.panelArray.push(this.panel);
    this.panel.webview.onDidReceiveMessage(message => {
      if (!message || typeof message !== 'object' || message.command !== 'openCoveragePage'
        || typeof message.path !== 'string') {
        vscode.window.showErrorMessage('Invalid coverage page path.');
        return;
      }
      const targetPath = message.path;
      let page: string;
      try {
        page = CjcovWebview.html(targetPath);
      } catch (error) {
        vscode.window.showErrorMessage(`Failed to load coverage page: ${error.message}`);
        return;
      }
      super.newPanel('cjcovhtml', path.basename(targetPath), { localResourceRoots: [] });
      this.panel.webview.html = page;
      this.panelArray.push(this.panel);
    });

    this.execfunc(Commands.CJPM_CLEAN, Utility.getCjRootProjectPath());
  }

  async execfunc(cmd: string, cwdPath?: string, filePath?: string): Promise<boolean> {
    let curPath = filePath;
    let newCmd = cmd;
    if (curPath === undefined) {
      curPath = '';
    } else {
      newCmd = newCmd + curPath;
    }
    const exec = util.promisify(cp.exec);
    try {
      let { stdout, stderr } = await exec(Utility.getExecCmd(newCmd), { cwd: cwdPath, encoding: 'binary' });
      let implement = Commands.LINUX_IMPLEMENT;
      if (process.platform === 'win32') {
        implement = Commands.WIN_IMPLEMENT;
      }
      if (newCmd !== Commands.CJPM_RUN && newCmd !== Commands.CJPM_CLEAN) {
        OutputHelper.appendLine(stdout);
      }
      return true;
    } catch (error) {
      OutputHelper.appendLine(Utility.translateMessage(error.stderr));
      if (newCmd === Commands.CJPM_COVERAGE) {
        this.execfunc(Commands.CJPM_CLEAN, Utility.getCjRootProjectPath());
        return false;
      }
      return false;
    }
  }
}

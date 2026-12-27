/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This source file is part of the Cangjie project, licensed under Apache-2.0
 * with Runtime Library Exception.
 *
 * See https://cangjie-lang.cn/pages/LICENSE for license information.
 */

const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    this.textContent = '';
  }
  get childNodes() { return this.children; }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  appendChild(child) { this.children.push(child); return child; }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
  addEventListener(name, handler) { this.listeners[name] = handler; }
  get innerHTML() { return this.children.map(child => child.tag === 'a' ? '<a>' : child.textContent).join(''); }
  set innerHTML(value) { throw new Error(`HTML injection attempted: ${value}`); }
}

function loadTree() {
  const ids = new Map();
  const posted = [];
  const handlers = {};
  const document = {
    getElementById(id) { if (!ids.has(id)) ids.set(id, new Element('table')); return ids.get(id); },
    createElement(tag) { return new Element(tag); },
  };
  const window = {addEventListener(name, handler) { handlers[name] = handler; }};
  const source = fs.readFileSync(path.join(__dirname, '../src/buildProject/require-tree-by-ui.ts'), 'utf8');
  const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2019}}).outputText;
  const context = vm.createContext({window, document, exports: {}, acquireVsCodeApi: () => ({postMessage(msg) { posted.push(msg); }})});
  vm.runInContext(js, context);
  return {ids, posted, send(message) {
    context.payload = JSON.stringify(message);
    handlers.message({data: vm.runInContext('JSON.parse(payload)', context)});
  }};
}

test('dependency markup remains literal text and delete sends the original name', () => {
  const tree = loadTree();
  const name = '<a href="command:cangjie.run">run</a>';
  const pathValue = '<a href="command:cangjie.install.customParameter">install</a>';
  tree.send({command: 'settedRequire', requireType: 'dependencies', requireLibs: {
    [name]: {version: '1.0', path: pathValue},
  }});
  const row = tree.ids.get('dependencies').children[0];
  assert.equal(row.children[0].textContent, name);
  assert.equal(row.children[2].textContent, pathValue);
  assert.equal(row.children[0].children.length, 0);
  assert.equal(row.children[2].children.length, 0);
  row.children[3].children[0].listeners.click();
  assert.equal(tree.posted[1].requireName, name);
});

test('bin dependency path-option markup stays text; invalid and oversized payloads are ignored', () => {
  const tree = loadTree();
  const malicious = '<a href="command:cangjie.run">run</a>';
  tree.send({command: 'settedRequire', requireType: 'bin-dependencies', requireLibs: {'path-option': [malicious]}});
  assert.equal(tree.ids.get('path-option').children[0].children[0].textContent, malicious);
  tree.send({command: 'settedRequire', requireType: 'dependencies', requireLibs: 'unexpected'});
  tree.send({command: 'settedRequire', requireType: 'dependencies', requireLibs: {huge: 'x'.repeat(1024 * 1024)}});
  assert.equal(tree.ids.get('path-option').children.length, 1);
});

test('custom install options reject shell syntax before sending to terminal', async () => {
  const handlers = {};
  const sent = [];
  const warnings = [];
  let setting = 'x & echo injected';
  const vscode = {
    commands: {registerCommand(id, callback) { handlers[id] = callback; return {dispose() {}}; }},
    workspace: {getConfiguration() { return {get() { return setting; }}; }},
    window: {showWarningMessage(message) { warnings.push(message); }},
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/buildProject/cjpm-install-collection.ts'), 'utf8');
  const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019}}).outputText;
  const exports = {};
  const mocked = {
    vscode,
    '../util/utils': {Utility: {}},
    '../util/ternimal-helper': {TerminalHelper: {execCommand(command) { sent.push(command); }}},
    './multi-step-choose': {MultiStepChoose: {}},
  };
  vm.runInNewContext(js, {exports, require(id) { return mocked[id]; }});
  new exports.CjpmInstallCollection({subscriptions: []});
  await handlers['cangjie.install.customParameter']();
  assert.equal(sent.length, 0);
  assert.equal(warnings.length, 1);
  setting = '--root C:\\safe-folder --skip-build';
  await handlers['cangjie.install.customParameter']();
  assert.deepEqual(sent, ['cjpm install --root C:\\safe-folder --skip-build']);
});

test('dependency panel disables command URIs and loads a nonce-based CSP', () => {
  const panels = [];
  const vscode = {
    EventEmitter: class {},
    Disposable: {from() { return {dispose() {}}; }},
    ViewColumn: {One: 1},
    Uri: {file(filePath) { return {toString() { return filePath; }}; }},
    window: {createWebviewPanel(viewType, title, column, options) {
      const panel = {
        options,
        webview: {
          cspSource: 'vscode-webview:',
          asWebviewUri(uri) { return uri; },
          onDidReceiveMessage() { return {dispose() {}}; },
        },
        onDidDispose() { return {dispose() {}}; },
      };
      panels.push(panel);
      return panel;
    }},
  };
  const source = fs.readFileSync(path.join(__dirname, '../src/buildProject/view-provider.ts'), 'utf8');
  const js = ts.transpileModule(source, {compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2019}}).outputText;
  const exports = {};
  vm.runInNewContext(js, {
    exports,
    require(id) {
      return id === 'vscode' ? vscode : id === '../util/utils' ? {Utility: {checkIsValid: value => value !== undefined}} : require(id);
    },
  });
  const provider = new exports.ViewProvider({extensionPath: path.join(__dirname, '../../..')});
  provider.createOrShow('html/requireTree.html', 'requireTreeByUI.js', 'requireSet.css');
  assert.equal(panels[0].options.enableCommandUris, false);
  assert.match(panels[0].webview.html, /default-src 'none'/);
  assert.match(panels[0].webview.html, /script-src 'nonce-[A-Za-z0-9+/=]+'/);
  assert.doesNotMatch(panels[0].webview.html, /\{\{(?:nonce|csp_source)\}\}/);
});

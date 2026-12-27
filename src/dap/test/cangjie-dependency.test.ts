/*
 * Copyright (c) Huawei Technologies Co., Ltd. 2026. All rights reserved.
 * This source file is part of the Cangjie project, licensed under Apache-2.0
 * with Runtime Library Exception.
 */

import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockParse = jest.fn();
const mockWarning = jest.fn();
let mockRoot: string;

jest.mock('vscode', () => ({
  workspace: {get workspaceFolders() { return [{uri: {fsPath: mockRoot}}]; }},
  commands: {executeCommand: (...args: unknown[]) => mockParse(...args)},
  window: {showWarningMessage: (...args: unknown[]) => mockWarning(...args)},
}), {virtual: true});
jest.mock('../src/command', () => ({tomlParser: 'cangjie.toml.parser'}));
jest.mock('../src/common-utils', () => ({
  checkFieldNotBlank: (value: unknown) => typeof value === 'string' && value.length > 0,
  checkIsValid: (value: unknown) => value !== undefined && value !== null,
  isEmpty: (value: unknown) => !value,
}));

import {CangjieDependency} from '../src/config/cangjie-dependency';

function manifest(dir: string, dependencies: Record<string, string> = {}, withPackage = true): void {
  fs.mkdirSync(dir, {recursive: true});
  const data: Record<string, unknown> = {};
  if (withPackage) {
    data.package = {name: path.basename(dir)};
  }
  if (Object.keys(dependencies).length) {
    data.dependencies = Object.fromEntries(Object.entries(dependencies).map(([name, target]) => [name, {path: target}]));
  }
  fs.writeFileSync(path.join(dir, 'cjpm.toml'), JSON.stringify(data));
}

beforeEach(() => {
  mockRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cangjie-dependency-'));
  mockParse.mockReset().mockImplementation((_command: string, file: string) => JSON.parse(fs.readFileSync(file, 'utf8')));
  mockWarning.mockReset();
});

afterEach(() => fs.rmSync(mockRoot, {recursive: true, force: true}));

test('self and mutual cycles are each parsed once', async () => {
  manifest(mockRoot, {self: '.', child: 'child'});
  manifest(path.join(mockRoot, 'child'), {parent: '..'});
  const resolver = new CangjieDependency();
  await resolver.getAllDependencies();
  expect(mockParse).toHaveBeenCalledTimes(2);
  expect(resolver.dependencyModuleSet.size).toBe(3);
});

test('shared diamond nodes are each parsed once', async () => {
  const depth = 10;
  for (let level = 0; level < depth; level++) {
    const parents = level === 0 ? [mockRoot] : ['a', 'b'].map(name => path.join(mockRoot, `l${level}`, name));
    const children = ['a', 'b'].map(name => path.join(mockRoot, `l${level + 1}`, name));
    for (const parent of parents) {
      manifest(parent, {a: children[0], b: children[1]});
    }
  }
  for (const name of ['a', 'b']) {
    manifest(path.join(mockRoot, `l${depth}`, name));
  }
  await new CangjieDependency().getAllDependencies();
  expect(mockParse).toHaveBeenCalledTimes(1 + 2 * depth);
});

test('missing manifest is skipped and workspace-only manifest is supported', async () => {
  manifest(mockRoot, {valid: 'valid', missing: 'missing'}, false);
  manifest(path.join(mockRoot, 'valid'));
  fs.mkdirSync(path.join(mockRoot, 'missing'));
  await new CangjieDependency().getAllDependencies();
  expect(mockParse).toHaveBeenCalledTimes(2);
});

test('path dependencies outside workspace and through symlinks are ignored', async () => {
  const external = fs.mkdtempSync(path.join(os.tmpdir(), 'cangjie-external-'));
  try {
    manifest(external);
    fs.symlinkSync(external, path.join(mockRoot, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    manifest(mockRoot, {outside: external, linked: 'linked', valid: 'valid'});
    manifest(path.join(mockRoot, 'valid'));
    await new CangjieDependency().getAllDependencies();
    expect(mockParse).toHaveBeenCalledTimes(2);
    expect(mockWarning).toHaveBeenCalledTimes(2);
  } finally {
    fs.rmSync(external, {recursive: true, force: true});
  }
});

test('excessive dependency depth stops with a diagnostic error', async () => {
  for (let level = 0; level < 65; level++) {
    const dir = level ? path.join(mockRoot, `level${level}`) : mockRoot;
    manifest(dir, {next: path.join(mockRoot, `level${level + 1}`)});
  }
  await expect(new CangjieDependency().getAllDependencies()).rejects.toThrow('exceeds the allowed depth');
});

test('excessive number of dependencies stops before parsing more manifests', async () => {
  const dependencies: Record<string, string> = {};
  for (let index = 0; index < 1024; index++) {
    dependencies[`dep${index}`] = `missing${index}`;
  }
  manifest(mockRoot, dependencies);
  await expect(new CangjieDependency().getAllDependencies()).rejects.toThrow('exceeds the allowed depth or number');
  expect(mockParse).toHaveBeenCalledTimes(1);
});

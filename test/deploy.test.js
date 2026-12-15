'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe';
const BASH = process.platform === 'win32' && fs.existsSync(GIT_BASH) ? GIT_BASH : 'bash';
const bashPath = (value) => {
  if (process.platform !== 'win32') return value;
  const normalized = value.replace(/\\/g, '/');
  return normalized.replace(/^([A-Za-z]):\//, (_, drive) => `/${drive.toLowerCase()}/`);
};

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    cwd: options.cwd || ROOT,
    env: { ...process.env, ...(options.env || {}) },
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, `${command} ${args.join(' ')}\n${result.stdout}\n${result.stderr}`);
  return result;
}

function makeRelease(dir, version, extraFile) {
  fs.mkdirSync(path.join(dir, 'deploy'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'version.txt'), version);
  fs.writeFileSync(path.join(dir, 'deploy', 'smoke-test.sh'), '#!/bin/bash\nexit 0\n');
  fs.writeFileSync(path.join(dir, 'deploy', 'server-setup.sh'), '#!/bin/bash\nexit 0\n');
  fs.writeFileSync(path.join(dir, '启动.sh'), '#!/bin/bash\nexit 0\n');
  if (extraFile) fs.writeFileSync(path.join(dir, extraFile), extraFile);
}

test('发布脚本成功更新并在冒烟失败时恢复完整旧版本', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jyh-deploy-'));
  const app = path.join(temp, 'app');
  const release1 = path.join(temp, 'release1');
  const release2 = path.join(temp, 'release2');
  const backup = path.join(temp, 'backups');
  const archive1 = path.join(temp, 'release1.tar.gz');
  const archive2 = path.join(temp, 'release2.tar.gz');
  fs.mkdirSync(app, { recursive: true });
  fs.mkdirSync(path.join(app, 'tmp', 'jobs'), { recursive: true });
  fs.mkdirSync(path.join(app, 'logs'), { recursive: true });
  fs.mkdirSync(path.join(app, '.git'), { recursive: true });
  fs.writeFileSync(path.join(app, 'version.txt'), 'old');
  fs.writeFileSync(path.join(app, 'config.local.json'), '{"secret":true}');
  fs.writeFileSync(path.join(app, '.deploy-revision'), 'old-sha');
  fs.writeFileSync(path.join(app, 'tmp', 'jobs', 'job.json'), '{"job":1}');
  fs.writeFileSync(path.join(app, 'logs', 'out.log'), 'keep-log');

  makeRelease(release1, 'release-1', 'first.txt');
  makeRelease(release2, 'release-2', 'stale-from-failed-release.txt');
  run(BASH, ['-c', 'tar --force-local -czf "$1" -C "$2" .', '_', bashPath(archive1), bashPath(release1)]);
  run(BASH, ['-c', 'tar --force-local -czf "$1" -C "$2" .', '_', bashPath(archive2), bashPath(release2)]);

  const script = path.join(ROOT, 'deploy', 'release.sh');
  run(BASH, [bashPath(script), bashPath(archive1), bashPath(app), 'test-app'], {
    env: {
      DEPLOY_BACKUP_ROOT: bashPath(backup),
      DEPLOY_RESTART_COMMAND: 'true',
      DEPLOY_SMOKE_COMMAND: 'test -f first.txt',
      DEPLOY_REVISION: 'release-1-sha'
    }
  });
  assert.equal(fs.readFileSync(path.join(app, 'version.txt'), 'utf8'), 'release-1');
  assert.equal(fs.readFileSync(path.join(app, '.deploy-revision'), 'utf8').trim(), 'release-1-sha');
  assert.equal(fs.readFileSync(path.join(app, 'config.local.json'), 'utf8'), '{"secret":true}');
  assert.equal(fs.readFileSync(path.join(app, 'tmp', 'jobs', 'job.json'), 'utf8'), '{"job":1}');
  assert.equal(fs.readFileSync(path.join(app, 'logs', 'out.log'), 'utf8'), 'keep-log');

  const failed = spawnSync(BASH, [bashPath(script), bashPath(archive2), bashPath(app), 'test-app'], {
    cwd: ROOT,
    env: {
      ...process.env,
      DEPLOY_BACKUP_ROOT: bashPath(backup),
      DEPLOY_RESTART_COMMAND: 'true',
      DEPLOY_SMOKE_COMMAND: 'false',
      DEPLOY_REVISION: 'release-2-sha'
    },
    encoding: 'utf8'
  });
  assert.notEqual(failed.status, 0);
  assert.equal(fs.readFileSync(path.join(app, 'version.txt'), 'utf8'), 'release-1');
  assert.equal(fs.existsSync(path.join(app, 'stale-from-failed-release.txt')), false);
  assert.equal(fs.readFileSync(path.join(app, '.deploy-revision'), 'utf8').trim(), 'release-1-sha');
  assert.equal(fs.readFileSync(path.join(app, 'config.local.json'), 'utf8'), '{"secret":true}');
  assert.equal(fs.readFileSync(path.join(app, 'tmp', 'jobs', 'job.json'), 'utf8'), '{"job":1}');
  assert.equal(fs.readFileSync(path.join(app, 'logs', 'out.log'), 'utf8'), 'keep-log');
});

test('发布时保留服务器已采集的发现页缓存', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'jyh-deploy-cache-'));
  const app = path.join(temp, 'app');
  const release = path.join(temp, 'release');
  const backup = path.join(temp, 'backups');
  const archive = path.join(temp, 'release.tar.gz');
  fs.mkdirSync(path.join(app, 'data'), { recursive: true });
  fs.writeFileSync(path.join(app, 'data', 'discovery-news.json'), '{"server":"collected"}');
  makeRelease(release, 'release-1');
  fs.mkdirSync(path.join(release, 'data'), { recursive: true });
  fs.writeFileSync(path.join(release, 'data', 'discovery-news.json'), '{"seed":"stale"}');
  run(BASH, ['-c', 'tar --force-local -czf "$1" -C "$2" .', '_', bashPath(archive), bashPath(release)]);

  const script = path.join(ROOT, 'deploy', 'release.sh');
  run(BASH, [bashPath(script), bashPath(archive), bashPath(app), 'test-app'], {
    env: {
      DEPLOY_BACKUP_ROOT: bashPath(backup),
      DEPLOY_RESTART_COMMAND: 'true',
      DEPLOY_SMOKE_COMMAND: 'true',
      DEPLOY_REVISION: 'release-1-sha'
    }
  });
  assert.equal(fs.readFileSync(path.join(app, 'data', 'discovery-news.json'), 'utf8'), '{"server":"collected"}');
});

test('正式与测试工作流使用独立发布包和上传目录，且不取消执行中的部署', () => {
  const prod = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'deploy.yml'), 'utf8');
  const testWorkflow = fs.readFileSync(path.join(ROOT, '.github', 'workflows', 'deploy-test.yml'), 'utf8');
  assert.match(prod, /RELEASE_FILE: jiayouhui-production-\$\{\{ github\.sha \}\}\.tar\.gz/);
  assert.match(testWorkflow, /RELEASE_FILE: jiayouhui-test-\$\{\{ github\.sha \}\}\.tar\.gz/);
  assert.match(prod, /REMOTE_UPLOAD_DIR: \/tmp\/jiayouhui-upload-production\//);
  assert.match(testWorkflow, /REMOTE_UPLOAD_DIR: \/tmp\/jiayouhui-upload-test\//);
  assert.match(prod, /group: deploy-production-.*cancel-in-progress: false/s);
  assert.match(testWorkflow, /group: deploy-test\s+cancel-in-progress: false/s);
});

test('Nginx 限流区声明位于 http 上下文而不是 server 内', () => {
  const config = fs.readFileSync(path.join(ROOT, 'deploy', 'nginx.conf'), 'utf8');
  assert.ok(config.indexOf('limit_req_zone') < config.indexOf('server {'));
  assert.doesNotMatch(config.slice(config.indexOf('server {')), /limit_req_zone/);
});

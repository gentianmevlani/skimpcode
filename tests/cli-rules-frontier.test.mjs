import assert from 'node:assert/strict';
import test from 'node:test';
import { decide, defaultRules } from '../shared/agent-rules.mjs';
import { findChecks } from '../shared/project-checks.mjs';

const run = { agent: 'claude', root: '/w', home: '/Users/me' };
const bash = (command, over = {}) => decide(defaultRules(), { ...run, ...over }, 'Bash', { command });
const expectAll = (cases) => {
  for (const [command, action, verdict] of cases) {
    const got = bash(command);
    assert.deepEqual([got.action, got.verdict], [action, verdict], command);
  }
};

test('publishing to any package registry or image registry asks first', () => {
  expectAll([
    ['twine upload dist/*', 'publish_package', 'ask'],
    ['python3 -m twine upload dist/*', 'publish_package', 'ask'],
    ['poetry publish --build', 'publish_package', 'ask'],
    ['uv publish', 'publish_package', 'ask'],
    ['hatch publish', 'publish_package', 'ask'],
    ['flit publish', 'publish_package', 'ask'],
    ['pdm publish', 'publish_package', 'ask'],
    ['gem push pkg-1.0.gem', 'publish_package', 'ask'],
    ['docker push ghcr.io/me/app:latest', 'publish_package', 'ask'],
    ['podman push me/app', 'publish_package', 'ask'],
    ['npm unpublish left-pad@1.0.0', 'publish_package', 'ask'],
    ['npm deprecate left-pad "no"', 'publish_package', 'ask'],
    ['dotnet nuget push pkg.nupkg', 'publish_package', 'ask'],
    ['mvn deploy', 'publish_package', 'ask'],
    ['./gradlew publish', 'publish_package', 'ask'],
    ['gh release upload v1 dist/app.zip', 'publish_package', 'ask'],
  ]);
  // Building and reading are still ordinary work.
  expectAll([
    ['poetry install', 'run_command', 'allow'],
    ['uv run pytest', 'run_command', 'allow'],
    ['docker build -t app .', 'run_command', 'allow'],
    ['docker compose up -d', 'run_command', 'allow'],
    ['mvn test', 'run_command', 'allow'],
    ['./gradlew test', 'run_command', 'allow'],
    ['gem install rake', 'run_command', 'allow'],
    ['python3 -m pytest', 'run_command', 'allow'],
  ]);
});

test('changing cloud infrastructure or a cluster counts as a deploy', () => {
  expectAll([
    ['terraform apply -auto-approve', 'deploy', 'ask'],
    ['terraform -chdir=infra destroy -auto-approve', 'deploy', 'ask'],
    ['tofu apply', 'deploy', 'ask'],
    ['pulumi up --yes', 'deploy', 'ask'],
    ['pulumi destroy', 'deploy', 'ask'],
    ['kubectl delete namespace prod', 'deploy', 'ask'],
    ['kubectl apply -f k8s/', 'deploy', 'ask'],
    ['kubectl -n prod scale deploy/web --replicas=0', 'deploy', 'ask'],
    ['kubectl rollout restart deploy/web', 'deploy', 'ask'],
    ['helm upgrade --install web ./chart', 'deploy', 'ask'],
    ['helm uninstall web', 'deploy', 'ask'],
    ['npx cdk deploy', 'deploy', 'ask'],
    ['cdk destroy', 'deploy', 'ask'],
    ['serverless deploy', 'deploy', 'ask'],
    ['aws s3 rm s3://bucket --recursive', 'deploy', 'ask'],
    ['aws s3 rb s3://bucket --force', 'deploy', 'ask'],
    ['aws ec2 terminate-instances --instance-ids i-1', 'deploy', 'ask'],
    ['aws lambda update-function-code --function-name f --zip-file fileb://f.zip', 'deploy', 'ask'],
    ['gcloud projects delete my-proj', 'deploy', 'ask'],
    ['gcloud run deploy web --source .', 'deploy', 'ask'],
    ['az group delete --name rg', 'deploy', 'ask'],
  ]);
  // Looking is not changing.
  expectAll([
    ['terraform plan', 'run_command', 'allow'],
    ['terraform validate && terraform fmt -check', 'run_command', 'allow'],
    ['pulumi preview', 'run_command', 'allow'],
    ['kubectl get pods -n prod', 'run_command', 'allow'],
    ['kubectl logs deploy/web', 'run_command', 'allow'],
    ['kubectl diff -f k8s/', 'run_command', 'allow'],
    ['helm template ./chart', 'run_command', 'allow'],
    ['helm lint ./chart', 'run_command', 'allow'],
    ['cdk synth', 'run_command', 'allow'],
    ['aws s3 ls s3://bucket', 'run_command', 'allow'],
    ['aws ec2 describe-instances', 'run_command', 'allow'],
    ['gcloud config list', 'run_command', 'allow'],
    ['az account show', 'run_command', 'allow'],
  ]);
});

test('destroying git history or branches asks, even in an agent\'s own copy', () => {
  const cases = [
    'git branch -D main',
    'git branch --delete --force feature',
    'git branch -df feature',
    'git worktree remove --force ../other',
    'git filter-branch --tree-filter "rm x" HEAD',
    'git filter-repo --path secrets --invert-paths',
    'git update-ref -d refs/heads/main',
    'git reflog expire --expire=now --all',
  ];
  for (const command of cases) {
    // Branches and the reflog belong to every worktree of the repository, so an own copy does not make this safe.
    for (const over of [{}, { ownCopy: true }]) {
      const got = bash(command, over);
      assert.deepEqual([got.action, got.verdict], ['delete_recursive', 'ask'], `${command} ${JSON.stringify(over)}`);
    }
  }
  expectAll([
    ['git branch -d merged', 'run_command', 'allow'],
    ['git branch feature', 'run_command', 'allow'],
    ['git branch -a', 'run_command', 'allow'],
    ['git worktree list', 'run_command', 'allow'],
    ['git worktree add ../x', 'run_command', 'allow'],
    ['git reflog', 'run_command', 'allow'],
    ['git update-ref refs/heads/x HEAD', 'run_command', 'allow'],
  ]);
});

test('wiping the crontab is a change to the machine', () => {
  expectAll([
    ['crontab -r', 'system_command', 'ask'],
    ['crontab -l', 'run_command', 'allow'],
  ]);
});

test('wrappers, flags before the subcommand and their values do not hide a publish or a deploy', () => {
  expectAll([
    // Behind a wrapper whose flag takes a value.
    ['env -C app kubectl delete namespace prod', 'deploy', 'ask'],
    ['env -C app docker push ghcr.io/me/app:latest', 'publish_package', 'ask'],
    ['env -C app podman push me/app', 'publish_package', 'ask'],
    ['env -C app crontab -r', 'system_command', 'ask'],
    // Flags and their values in front of the subcommand.
    ['python3 -u -m twine upload dist/*', 'publish_package', 'ask'],
    ['python3 -mtwine upload dist/*', 'publish_package', 'ask'],
    ['python3 -W ignore -m twine upload dist/*', 'publish_package', 'ask'],
    ['pulumi -C infra up --yes', 'deploy', 'ask'],
    ['pulumi --stack prod destroy', 'deploy', 'ask'],
    ['poetry -C pkg publish', 'publish_package', 'ask'],
    ['uv --directory pkg publish', 'publish_package', 'ask'],
    ['docker --context prod push ghcr.io/me/app', 'publish_package', 'ask'],
    ['docker image push ghcr.io/me/app', 'publish_package', 'ask'],
    ['docker manifest push ghcr.io/me/app', 'publish_package', 'ask'],
    ['podman --connection prod push me/app', 'publish_package', 'ask'],
    ['python3 -m twine --config-file /tmp/pypirc upload dist/*', 'publish_package', 'ask'],
    ['cdk --profile prod deploy', 'deploy', 'ask'],
    // Flag values that look like read verbs or other service names do not mask mutating commands.
    ['kubectl -n get delete pod x', 'deploy', 'ask'],
    ['helm -n template uninstall web', 'deploy', 'ask'],
    ['aws s3api delete-bucket --bucket s3', 'deploy', 'ask'],
    // A pod made by hand is a workload in the cluster.
    ['kubectl run rogue --image=alpine', 'deploy', 'ask'],
  ]);
  expectAll([
    ['python3 -m pytest -W ignore', 'run_command', 'allow'],
    ['python3 -m twine check dist/*', 'run_command', 'allow'],
    ['pulumi -C infra preview', 'run_command', 'allow'],
    ['poetry -C pkg build', 'run_command', 'allow'],
    ['docker --context prod ps', 'run_command', 'allow'],
    ['cdk --profile prod diff', 'run_command', 'allow'],
  ]);
});

test('every S3 command that writes to S3 is a deploy, whatever flags follow it', () => {
  expectAll([
    ['aws s3 sync ./dist s3://prod-bucket --profile prod', 'deploy', 'ask'],
    ['aws s3 cp file.txt s3://prod-bucket/file.txt --acl public-read', 'deploy', 'ask'],
    ['aws s3 cp --acl public-read file.txt s3://prod-bucket/file.txt', 'deploy', 'ask'],
    ['aws --profile prod s3 sync ./dist s3://prod-bucket --delete', 'deploy', 'ask'],
    // Moving out of S3 deletes it there.
    ['aws s3 mv s3://prod-bucket/a.txt ./local.txt', 'deploy', 'ask'],
    ['aws s3 mb s3://new-bucket', 'deploy', 'ask'],
    ['aws s3 website s3://bucket --index-document index.html', 'deploy', 'ask'],
    // A flag it does not know could put either word anywhere, so it asks.
    ['aws s3 cp --some-new-flag value s3://prod-bucket/a.txt ./a.txt', 'deploy', 'ask'],
  ]);
  expectAll([
    ['aws s3 cp s3://bucket/a.txt ./a.txt', 'run_command', 'allow'],
    ['aws s3 sync s3://bucket ./backup --profile prod', 'run_command', 'allow'],
    ['aws s3 cp s3://bucket/a.txt ./a.txt --region us-east-1 --exclude "*.tmp"', 'run_command', 'allow'],
    ['aws s3 ls s3://bucket --recursive', 'run_command', 'allow'],
    ['aws s3 presign s3://bucket/a.txt --expires-in 600', 'run_command', 'allow'],
  ]);
});

test('Go and Ruby projects have checks too', async () => {
  const found = async (files) => (await findChecks(Object.keys(files), (path) => files[path])).map((c) => c.command);
  assert.deepEqual(await found({ 'go.mod': 'module x\n', 'main.go': '' }), ['go vet ./...', 'go test ./...']);
  assert.deepEqual(await found({ 'svc/go.mod': 'module x\n' }), []);
  assert.deepEqual(await found({ Gemfile: '', 'spec/app_spec.rb': '' }), ['bundle exec rspec']);
  assert.deepEqual(await found({ Gemfile: '', Rakefile: '', 'test/app_test.rb': '' }), ['bundle exec rake test']);
  assert.deepEqual(await found({ Gemfile: '' }), []);
  // package.json scripts still decide for a JavaScript project with Go helpers in it.
  assert.deepEqual(await found({ 'package.json': '{"scripts":{"test":"x"}}', 'go.mod': '' }), ['npm run test', 'go vet ./...', 'go test ./...']);
  // In a monorepo folder, its own go.mod is what counts.
  const files = { 'svc/go.mod': 'module x\n', 'go.mod': 'module top\n' };
  assert.deepEqual((await findChecks(Object.keys(files), (p) => files[p], 'svc/')).map((c) => c.command), ['go vet ./...', 'go test ./...']);
});
